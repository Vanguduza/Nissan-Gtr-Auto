FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libvips42 && rm -rf /var/lib/apt/lists/*
COPY profile.py /opt/profile.py
COPY gows-fixture /opt/gows
RUN chmod 0555 /opt/gows
USER 65534:65534
HEALTHCHECK --interval=15s --timeout=2s --start-period=15s CMD ["python3", "-B", "-c", "from pathlib import Path; raise SystemExit(not any(p.is_socket() for p in Path('/tmp').glob('gows-profile-*/gows.sock')))"]
ENTRYPOINT ["python3", "-B", "/opt/profile.py", "--binary", "/opt/gows"]
