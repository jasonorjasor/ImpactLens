from benchmarks.mutation.docker_groundtruth import (
    crashed,
    failing_files,
    faulty_source,
    next_faults,
    pytest_command,
)

OUTPUT = '''FAILED is only a word here
ERROR tests/test_log.py printed by a test
=========================== short test summary info ============================
FAILED tests/test_b.py::test_two - AssertionError: assert 1 == 2
FAILED tests/test_b.py::TestThree::test_x[a.py::b] - ValueError
ERROR tests/test_a.py - ImportError: cannot import name 'x'
2 failed, 1 error in 0.10s
'''


def test_failing_files_come_from_the_summary_only():
    assert failing_files(OUTPUT) == ["tests/test_a.py", "tests/test_b.py"]
    assert failing_files("3 passed in 0.10s\n") == []


def test_a_stopped_run_is_a_crash_but_a_failed_test_is_not():
    assert not crashed(0, "3 passed") and not crashed(1, OUTPUT)
    assert crashed("timeout", "") and crashed(137, "")
    assert crashed(1, "FAILED tests/test_a.py::test_x - worker 'gw3' crashed while running 'tests/test_a.py::test_x'")


def test_a_fault_is_applied_to_a_copy():
    original = b"def f(a):\n    if a < 1:\n        return a\n    return 0\n"
    patch = "--- a/pkg/f.py\n+++ b/pkg/f.py\n@@ -1,4 +1,4 @@\n def f(a):\n-    if a < 1:\n+    if a <= 1:\n         return a\n     return 0\n"

    assert faulty_source(original, "pkg/f.py", patch) == original.replace(b"a < 1", b"a <= 1")


def test_faults_run_in_order_and_stop_when_enough_break_a_test():
    order = ["p-01", "p-02", "p-03", "p-04", "p-05"]

    assert next_faults(order, {}, set(), wanted=2) == ["p-01", "p-02"]
    assert next_faults(order, {"p-01": False}, {"p-02"}, wanted=2) == ["p-03"]
    assert next_faults(order, {"p-01": True}, {"p-02"}, wanted=2) == []
    assert next_faults(order, {"p-01": True, "p-02": False, "p-03": True}, set(), wanted=2) == []


def test_hypothesis_projects_skip_the_search_for_a_simple_example():
    seeded = pytest_command({"pytest_args": ["-n", "6", "--hypothesis-seed=0"]}, "tests")
    plain = pytest_command({"pytest_args": []}, "tests/test_a.py")

    assert seeded[-6:] == ["-p", "no_shrink", "tests", "-n", "6", "--hypothesis-seed=0"]
    assert "no_shrink" not in plain and plain[-1] == "tests/test_a.py"
