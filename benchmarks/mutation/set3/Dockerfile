FROM python:3.14.3-slim
ARG REQUIREMENTS PRETEND NO_COMPILER
ENV PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore
RUN useradd --create-home --uid 10001 bench
ADD --chown=bench source.tar /work/
WORKDIR /work
RUN export SETUPTOOLS_SCM_PRETEND_VERSION="$PRETEND"; { [ -z "$NO_COMPILER" ] || CC=true LDSHARED=true python -m pip install -q $NO_COMPILER; } && python -m pip install -q $REQUIREMENTS pytest-cov && python -m pip freeze --exclude-editable > /freeze.txt && chown -R bench /work
USER bench
