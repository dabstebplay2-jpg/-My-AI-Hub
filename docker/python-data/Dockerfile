FROM python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64

ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MPLBACKEND=Agg HOME=/tmp
COPY requirements.txt /build/requirements.txt
RUN --mount=type=secret,id=pip_ca \
    if [ -r /run/secrets/pip_ca ]; then export PIP_CERT=/run/secrets/pip_ca; fi \
    && python -m pip install --no-cache-dir --disable-pip-version-check --only-binary=:all: --require-hashes -r /build/requirements.txt \
    && python -m pip check
USER 65534:65534
WORKDIR /tmp
RUN python -I -B -c "import openpyxl, pandas, PIL, matplotlib.pyplot"
