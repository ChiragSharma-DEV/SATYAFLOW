"""
TRACR AI Agents — Configuration
Reads environment variables from backend/.env
"""
import os
from dotenv import load_dotenv

# Load from the parent directory's .env
load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), '..', '.env'))

MONGO_URI: str = os.getenv(
    'MONGO_URI',
    'mongodb://localhost:27017/intelligent_aml'
)

# Ensure intelligent_aml DB is selected
if 'mongodb+srv' in MONGO_URI and '/intelligent_aml' not in MONGO_URI:
    MONGO_URI = MONGO_URI.replace('?', 'intelligent_aml?', 1) if '?' in MONGO_URI \
        else MONGO_URI.rstrip('/') + '/intelligent_aml'

GEMINI_API_KEY: str = os.getenv('GEMINI_API_KEY', '')
GEMINI_MODEL: str = 'gemini-1.5-flash'

NODE_BACKEND_URL: str = os.getenv('NODE_BACKEND_URL', 'http://localhost:3000')

# State Coordinate Mapping (Latitude, Longitude) for major Indian states
STATE_COORDS = {
    "Maharashtra": [19.75, 75.71],
    "Delhi": [28.65, 77.22],
    "Karnataka": [15.31, 75.71],
    "Gujarat": [22.25, 71.19],
    "Tamil Nadu": [11.12, 78.65],
    "Kerala": [10.85, 76.27],
    "Rajasthan": [27.02, 74.21],
    "Punjab": [31.14, 75.34],
    "Uttar Pradesh": [26.84, 80.94],
    "Telangana": [18.11, 79.01],
    "West Bengal": [22.98, 87.85],
    "Madhya Pradesh": [22.97, 78.65],
    "Assam": [26.20, 92.93],
    "Odisha": [20.95, 85.09],
    "Bihar": [25.09, 85.31],
    "Andhra Pradesh": [15.91, 79.74],
    "Haryana": [29.05, 76.08],
}

