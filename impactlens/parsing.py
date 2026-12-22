"""Read Python source into symbols, calls, and imports."""

import ast
import io
import tokenize

from .function_details import describe
from .scopes import binding_counts


class SymbolVisitor(ast.NodeVisitor):
    def __init__(self):
        self.scope = []
        self.symbols = []
        self.nodes = []

    def _visit_symbol(self, node, kind):
        qualname = ".".join(self.scope + [node.name])
        self.symbols.append(
            {
                "kind": kind,
                "name": node.name,
                "qualname": qualname,
                "line_start": node.lineno,
                "line_end": node.end_lineno,
            }
        )
        self.nodes.append(node)
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    def visit_ClassDef(self, node):
        self._visit_symbol(node, "class")

    def visit_FunctionDef(self, node):
        self._visit_symbol(node, "function")

    def visit_AsyncFunctionDef(self, node):
        self._visit_symbol(node, "async_function")


def _syntax_tree(source):
    return source if isinstance(source, ast.AST) else ast.parse(source)


def extract_symbols(source):
    tree = _syntax_tree(source)
    visitor = SymbolVisitor()
    visitor.visit(tree)
    return visitor.symbols


def extract_described_symbols(tree):
    visitor = SymbolVisitor()
    visitor.visit(tree)
    return [
        symbol if symbol["kind"] == "class" else {**symbol, **describe(node)}
        for symbol, node in zip(visitor.symbols, visitor.nodes)
    ]


def decode_python_source(source):
    if isinstance(source, str):
        return source
    encoding, _ = tokenize.detect_encoding(io.BytesIO(source).readline)
    return source.decode(encoding)


class CallVisitor(ast.NodeVisitor):

    def __init__(self):
        self.current_function = None
        self.scope = []
        self.class_scope = []
        self.calls = []
        self.typed_parameters = {}
        self.local_objects = {}
        self.body_start = (0, 0)

    def _visit_function(self, node):
        previous_function = self.current_function
        previous_parameters, previous_start = self.typed_parameters, self.body_start
        previous_objects = self.local_objects
        self.typed_parameters = _typed_parameters(node) if not self.scope else {}
        self.local_objects = _local_objects(node)
        self.body_start = (node.body[0].lineno, node.body[0].col_offset)
        self.scope.append(node.name)
        self.current_function = ".".join(self.scope)

        self.generic_visit(node)

        self.scope.pop()
        self.current_function = previous_function
        self.typed_parameters, self.body_start = previous_parameters, previous_start
        self.local_objects = previous_objects

    def visit_Lambda(self, node):
        previous = self.typed_parameters, self.local_objects
        self.typed_parameters, self.local_objects = {}, {}
        self.generic_visit(node)
        self.typed_parameters, self.local_objects = previous

    def visit_ClassDef(self, node):
        previous_objects = self.local_objects
        self.local_objects = {}
        self.scope.append(node.name)
        self.class_scope.append(".".join(self.scope))
        self.generic_visit(node)
        self.class_scope.pop()
        self.scope.pop()
        self.local_objects = previous_objects

    def visit_FunctionDef(self, node):
        self._visit_function(node)

    def visit_AsyncFunctionDef(self, node):
        self._visit_function(node)

    def visit_Call(self, node):
        if isinstance(node.func, (ast.Name, ast.Attribute)):
            expression = ast.unparse(node.func)
            callee = expression
            if (
                isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id in {"self", "cls"}
                and self.class_scope
            ):
                callee = f"{self.class_scope[-1]}.{node.func.attr}"

            call = {
                "caller": self.current_function,
                "callee": callee,
                "line": node.lineno,
                "line_end": node.end_lineno,
                "column": node.col_offset,
                "expression": expression,
            }
            if (self.typed_parameters and not self.class_scope
                    and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name)
                    and (node.lineno, node.col_offset) >= self.body_start):
                receiver = node.func.value.id
                if receiver in self.typed_parameters:
                    call["receiver_annotation"] = self.typed_parameters[receiver]
            if isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name):
                created = self.local_objects.get(node.func.value.id)
                if created and node.func.attr not in created["replaced"]:
                    call["receiver_constructor"] = created["constructor"]
                    call["receiver_line"] = created["line"]
            if (self.class_scope and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Call)
                    and ast.unparse(node.func.value) == "super()"):
                call["super_of"] = self.class_scope[-1]
            self.calls.append(call)

        self.generic_visit(node)


def extract_calls(source):
    tree = _syntax_tree(source)
    visitor = CallVisitor()
    visitor.visit(tree)
    return visitor.calls


def extract_imports(source):
    tree = _syntax_tree(source)
    imports = []

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.append(
                    {
                        "local_name": alias.asname or alias.name.split(".")[0],
                        "module": alias.name,
                        "name": None,
                    }
                )
        elif isinstance(node, ast.ImportFrom):
            module = "." * node.level + (node.module or "")
            for alias in node.names:
                if alias.name != "*":
                    imports.append(
                        {
                            "local_name": alias.asname or alias.name,
                            "module": module,
                            "name": alias.name,
                        }
                    )

    return imports


def _dotted_name(node):
    if isinstance(node, ast.Attribute):
        return _dotted_name(node.value)
    return isinstance(node, ast.Name)


def _local_objects(function):
    """Names a function assigns once, to a new object: `app = Flask(...)`."""
    writes = binding_counts(function.body)
    args = function.args
    parameters = {arg.arg for arg in (*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg) if arg}
    local_names = parameters | set(writes)
    shared = set()
    replaced = {}
    for node in ast.walk(function):
        if isinstance(node, (ast.Global, ast.Nonlocal)):
            shared.update(node.names)
        elif (isinstance(node, ast.Attribute) and isinstance(node.ctx, (ast.Store, ast.Del))
              and isinstance(node.value, ast.Name)):
            replaced.setdefault(node.value.id, set()).add(node.attr)
        elif (isinstance(node, ast.Call) and len(node.args) >= 2 and isinstance(node.args[0], ast.Name)
              and isinstance(node.args[1], ast.Constant) and isinstance(node.args[1].value, str)):
            # Calls such as setattr and monkeypatch.setattr name the object, then the attribute they replace.
            replaced.setdefault(node.args[0].id, set()).add(node.args[1].value)

    objects = {}
    to_visit = list(function.body)
    while to_visit:
        node = to_visit.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        to_visit.extend(ast.iter_child_nodes(node))
        targets = node.targets if isinstance(node, ast.Assign) else [node.target] if isinstance(node, ast.AnnAssign) else []
        if (len(targets) != 1 or not isinstance(targets[0], ast.Name)
                or not isinstance(node.value, ast.Call) or not _dotted_name(node.value.func)):
            continue
        name = targets[0].id
        constructor = ast.unparse(node.value.func)
        if (writes[name] == 1 and name not in parameters and name not in shared
                and constructor.split(".")[0] not in local_names):
            objects[name] = {"constructor": constructor, "line": node.lineno,
                             "replaced": replaced.get(name, set()) | replaced.get(constructor, set())}
    return objects


def _typed_parameters(function):
    if getattr(function, "type_params", ()):
        return {}
    args = function.args
    names = {
        arg.arg: arg.annotation.id
        for arg in [*args.posonlyargs, *args.args, *args.kwonlyargs]
        if isinstance(arg.annotation, ast.Name)
    }
    if not names:
        return {}
    writes = binding_counts(function.body)
    return {name: None if writes[name] else annotation for name, annotation in names.items()}
