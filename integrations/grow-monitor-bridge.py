#!/usr/bin/env python3
"""
Grow Monitor Bridge - Feeds AC Infinity data from OpenClaw grow monitoring to CannaAI

Usage: python3 grow-monitor-bridge.py
"""

import sys
import json
import os
import requests
from pathlib import Path

# Configuration
CANNAI_URL = os.environ.get("CANNAAI_API_URL", "http://localhost:3000").rstrip("/")
GROW_LOGS_DIR = Path(os.environ.get("GROW_LOGS_DIR", "~/.openclaw/workspace/grow-logs")).expanduser()
API_TOKEN = os.environ.get("CANNAAI_API_TOKEN")
HEADERS = {"Authorization": f"Bearer {API_TOKEN}"} if API_TOKEN else {}

def extract_ac_infinity_data():
    """Read the latest measured environmental data."""
    try:
        with (GROW_LOGS_DIR / "data" / "latest.json").open() as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None

def send_to_cannai(data):
    """Send sensor data to CannaAI API"""
    url = f"{CANNAI_URL}/api/sensors"
    
    payload = {
        "temperature": data.get("inside_temp"),
        "humidity": data.get("inside_humidity"),
        "vpd": data.get("inside_vpd"),
        "source": "ac_infinity",
        "roomId": "3x3_tent"  # Configurable
    }
    
    try:
        response = requests.post(url, json=payload, headers=HEADERS, timeout=5)
        result = response.json()
        
        if response.status_code == 200:
            print(f"✅ Sensor data sent to CannaAI")
            if result.get("alerts"):
                print(f"⚠️  Alerts: {result['alerts']}")
            return True
        else:
            print(f"❌ CannaAI error: {result.get('error', 'Unknown error')}")
            return False
    except Exception as e:
        print(f"❌ Connection error: {e}")
        return False

def main():
    print("🌿 Grow Monitor → CannaAI Bridge")
    print("=" * 40)
    
    # Extract data
    data = extract_ac_infinity_data()
    if not data or any(data.get(key) is None for key in ("inside_temp", "inside_humidity")):
        sys.exit("No measured temperature and humidity found; no reading submitted.")
    print(f"📊 AC Infinity Data:")
    print(f"   Inside: {data.get('inside_temp')}°F, {data.get('inside_humidity')}% RH")
    print(f"   VPD: {data.get('inside_vpd')} kPa")
    
    # Send to CannaAI
    success = send_to_cannai(data)
    
    sys.exit(0 if success else 1)

if __name__ == "__main__":
    main()
