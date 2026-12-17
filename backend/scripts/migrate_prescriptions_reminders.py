"""
Idempotent database migration script for MedIntel:
Adds Digital Prescription Management columns to `prescriptions` and creates
`patient_medicines`, `medication_schedules`, `medication_history`, and
`refill_reminders` tables.

Usage (from medintel/backend):
    python scripts/migrate_prescriptions_reminders.py
"""
import os
import sys

# Ensure backend root is importable
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from sqlalchemy import inspect, text
from app.db.session import engine, Base, init_db


def run_migration() -> None:
    print("Running MedIntel schema migration for Digital Prescriptions & Medicine Reminders...")
    init_db()

    inspector = inspect(engine)
    tables = inspector.get_table_names()

    required_tables = [
        "prescriptions",
        "medicines",
        "patient_medicines",
        "medication_schedules",
        "medication_history",
        "refill_reminders",
    ]
    missing = [t for t in required_tables if t not in tables]
    if missing:
        raise RuntimeError(f"Migration incomplete; missing tables: {missing}")

    prescription_cols = {col["name"] for col in inspector.get_columns("prescriptions")}
    expected_rx_cols = {
        "user_id",
        "patient_name",
        "doctor_name",
        "prescription_date",
        "upload_date",
        "original_filename",
        "stored_filename",
        "file_path",
        "file_type",
        "mime_type",
        "file_size",
        "is_digital_upload",
    }
    missing_cols = expected_rx_cols - prescription_cols
    if missing_cols:
        raise RuntimeError(f"Migration incomplete; missing prescriptions columns: {missing_cols}")

    with engine.connect() as conn:
        for t in required_tables:
            cnt = conn.execute(text(f"SELECT COUNT(*) FROM [{t}]")).scalar()
            print(f"  [OK] {t}: {cnt} rows")

    print("Migration completed successfully.")


if __name__ == "__main__":
    run_migration()
