FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libvips42 && rm -rf /var/lib/apt/lists/*
COPY profile.py /opt/profile.py
COPY gows-fixture /opt/gows
RUN chmod 0555 /opt/gows
USER 65534:65534
ENTRYPOINT ["python3", "-B", "/opt/profile.py", "--binary", "/opt/gows"]
