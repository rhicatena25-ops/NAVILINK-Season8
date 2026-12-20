FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 NAVILINK_HOST=0.0.0.0 NAVILINK_PORT=8000 NAVILINK_PROXY=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN useradd --create-home app && chown -R app /app
USER app
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/api/health')"
CMD ["python", "serve.py"]
