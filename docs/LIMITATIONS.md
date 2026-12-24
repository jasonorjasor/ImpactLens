# What ImpactLens can miss

ImpactLens reads Python source without executing it. A reported path is a possible dependency, not proof of a failure. An empty report does not prove a change is safe.

Change detection focuses on functions and methods. Classes are parsed for structure, but class attributes and module-level code can change without producing a changed-function result.

Dynamic calls such as `getattr`, runtime-selected callbacks, monkey-patching, and generated code can be missed. Import and method resolution uses source-level rules rather than a full type system, so ambiguous calls may be unresolved or matched imperfectly. The analyzer does not run tests or analyze JavaScript, configuration, database changes, or external services. Parse errors are included in the report and indicate incomplete analysis.

A call to a function that a package passes on, such as `requests.get()` from
`requests/api.py`, is followed when the package imports that name exactly once.

Creating an object, such as `App("x")`, leads to `App.__init__`. After
`app = App("x")`, a call such as `app.run()` in the same function leads to
`App.run`. This is skipped when `app` is assigned more than once, is a parameter,
or has that method replaced in the function. A method that the class inherits
leads to the parent class that defines it, unless a parent before it comes from
outside the project. Methods changed by a decorator, objects stored at module
level, and pytest fixtures are not followed yet.

For a module-level function such as `def test_login(transport: BearerTransport)`,
ImpactLens can match `transport.get_login_response()` to a method defined on the
named class. This handles direct class imports, aliases, and one explicit package
re-export. Reassigned names, complex annotations, and runtime
dispatch can still leave connections unresolved.

Suggested test files are ranked in three groups: edited test files, tests that
reach the change through resolved calls (fewest call steps first), and test files
that only load the changed file through imports or a requested `conftest.py`
fixture (fewest imports first). When two files tie, one named after a changed file
comes first, then A to Z. The import group is a safety net: when a call
cannot be resolved, for example a method on a pytest fixture, the test file still appears.
ImpactLens does not infer endpoint coverage from HTTP test requests.
The web app and the GitHub Action choose a clear import root automatically. In the CLI,
set it with `--import-root`.

FastAPI support includes explicit function parameter dependencies (`Depends(helper)`
and inline `Annotated` forms), imported names, literal router prefixes, and direct
`app.include_router(...)` registrations. Evidence labels dependency declarations
separately from direct calls. Unmounted routers are labeled as declarations whose
addresses may be partial. Dynamic paths/prefixes, nested registration, shared
dependency type aliases, class dependencies, and app/router/decorator-level
dependencies are outside this first subset; recognized unsupported declarations
appear under Analysis limitations. This is not a complete list of every missed
framework pattern. Factory-built or conditionally configured apps are unsupported.
This interprets registrations in each snapshot; changing a module-level router
prefix or dependency setting alone can still produce no changed-function result.

Working-tree mode reads saved files, not unsaved editor changes. Rename detection uses Git metadata or conservative file similarity; ambiguous cases may appear as an addition and deletion.

Connection tracing is bounded across all changed functions and both snapshots:
50,000 tracing steps, 2,000 paths, 512 symbols per path, and 100,000 stored path
symbols. These are initial resource limits, not a measured hosting capacity.
Repeated calls retain their source locations but share one graph connection.
If a limit is reached, ImpactLens stops listing impact paths and says so in the
report (`evidence_limit`). Affected symbols, routes, and tests are still complete,
because they come from a reachability search that does not list every path.
`--all-paths` changes display length, not these tracing limits.
