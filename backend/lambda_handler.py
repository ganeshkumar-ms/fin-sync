"""AWS Lambda ASGI entrypoint for FIN SYNC FastAPI backend."""
from mangum import Mangum
from app.main import app

handler = Mangum(app, lifespan="on")
