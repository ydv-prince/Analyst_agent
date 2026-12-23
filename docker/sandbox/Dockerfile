FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MPLBACKEND=Agg \
    MPLCONFIGDIR=/tmp/matplotlib

RUN pip install --no-cache-dir \
    pandas==2.2.3 \
    numpy==2.1.3 \
    matplotlib==3.9.2 \
    scipy==1.14.1

RUN groupadd -g 1000 sandbox && \
    useradd -m -u 1000 -g 1000 -s /usr/sbin/nologin sandbox && \
    mkdir -p /data /work /out && \
    chown -R 1000:1000 /work /out

USER 1000:1000
WORKDIR /work
