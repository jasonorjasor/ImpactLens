"""Pytest plugin: report a failing Hypothesis test without looking for its simplest example.

The search can take minutes, and it does not change whether the test fails.
"""
import pytest
from hypothesis import Phase, settings


@pytest.hookimpl(trylast=True)
def pytest_configure():
    settings.register_profile("no_shrink", settings(),
                              phases=[Phase.explicit, Phase.reuse, Phase.generate, Phase.target])
    settings.load_profile("no_shrink")
