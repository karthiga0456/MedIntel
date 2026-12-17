"""
Tests for Medicine Reminder System module:
- Authentication & cross-user isolation (401 / 403)
- Manual medicine addition & schedule validation
- Schedule reminder generation & idempotency
- Marking Taken / Missed & remaining supply tracking
- Adherence calculation & history filtering
- Timing notifications & low-supply refill reminders + restocking
"""
from datetime import date, datetime, timedelta
import uuid

import pytest
from fastapi.testclient import TestClient

from app.db.session import init_db
from app.main import app


def _register_and_login(client: TestClient, email: str, password: str = "Pass@12345", role: str = "worker") -> dict:
    client.post("/api/v1/auth/register", json={"email": email, "password": password, "role": role})
    res = client.post("/api/v1/auth/login", data={"username": email, "password": password})
    assert res.status_code == 200, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def client():
    init_db()
    with TestClient(app, raise_server_exceptions=True) as c:
        yield c


def test_medicine_reminders_auth_required(client):
    assert client.get("/api/v1/reminders/dashboard").status_code == 401
    assert client.get("/api/v1/reminders/upcoming").status_code == 401
    assert client.post("/api/v1/reminders/medicines", json={}).status_code == 401


def test_medicine_reminder_lifecycle(client):
    worker_a = _register_and_login(client, f"rem_a_{uuid.uuid4().hex[:8]}@medintel.gov")
    worker_b = _register_and_login(client, f"rem_b_{uuid.uuid4().hex[:8]}@medintel.gov")

    today = date.today()
    end_dt = today + timedelta(days=2)

    # Validation checks: end_date < start_date
    bad_dates = client.post(
        "/api/v1/reminders/medicines",
        json={
            "name": "Metformin",
            "dosage": "500mg",
            "frequency": "once_daily",
            "start_date": end_dt.isoformat(),
            "end_date": today.isoformat(),
            "timings": ["08:00"],
        },
        headers=worker_a,
    )
    assert bad_dates.status_code == 400

    # Validation checks: invalid time format
    bad_time = client.post(
        "/api/v1/reminders/medicines",
        json={
            "name": "Metformin",
            "dosage": "500mg",
            "frequency": "once_daily",
            "start_date": today.isoformat(),
            "end_date": end_dt.isoformat(),
            "timings": ["25:99"],
        },
        headers=worker_a,
    )
    assert bad_time.status_code == 422

    # Choose two distinct timings today: one within upcoming 45 minutes (triggers timing notification), one later
    near_dt = datetime.now() + timedelta(minutes=15)
    if near_dt.date() != today:
        near_time = "23:45"
        second_time = "23:55"
    else:
        near_time = near_dt.strftime("%H:%M")
        second_time = "23:58" if near_time != "23:58" else "23:57"

    create_res = client.post(
        "/api/v1/reminders/medicines",
        json={
            "name": "Metformin",
            "dosage": "500mg",
            "form": "tablet",
            "frequency": "twice_daily",
            "start_date": today.isoformat(),
            "end_date": end_dt.isoformat(),
            "timings": [near_time, second_time],
            "total_quantity": 6,
            "remaining_quantity": 6,
            "dose_quantity": 1,
            "refill_threshold": 5,
            "instructions": "Take after meals",
        },
        headers=worker_a,
    )
    assert create_res.status_code == 200, create_res.text
    med = create_res.json()
    med_id = med["id"]
    assert med["name"] == "Metformin"
    assert med["remaining_quantity"] == 6
    assert med["is_low_stock"] is False
    assert med["formulary_medicine_id"] is not None  # matched WHO formulary Metformin

    # Fetch dashboard & verify generated reminders + timing notification (idempotent on repeated calls)
    dash1 = client.get("/api/v1/reminders/dashboard", headers=worker_a)
    assert dash1.status_code == 200
    d1 = dash1.json()
    assert len(d1["upcoming_reminders"]) >= 4  # at least 2 days * 2 timings within 48h
    notif_count_1 = len(d1["notifications"])

    dash2 = client.get("/api/v1/reminders/dashboard", headers=worker_a)
    assert dash2.status_code == 200
    assert len(dash2.json()["upcoming_reminders"]) == len(d1["upcoming_reminders"])
    assert len(dash2.json()["notifications"]) == notif_count_1  # no duplicate notifications

    first_entry_id = d1["upcoming_reminders"][0]["id"]
    second_entry_id = d1["upcoming_reminders"][1]["id"]

    # Cross-user access control: Worker B cannot view/modify Worker A's entries or medicines
    assert client.post(
        f"/api/v1/reminders/history/{first_entry_id}/status",
        json={"status": "taken"},
        headers=worker_b,
    ).status_code == 403
    assert client.delete(f"/api/v1/reminders/medicines/{med_id}", headers=worker_b).status_code == 403
    assert client.post(
        f"/api/v1/reminders/medicines/{med_id}/refill",
        json={"added_quantity": 10},
        headers=worker_b,
    ).status_code == 403

    # Mark first dose Taken -> remaining_quantity drops from 6 to 5 -> triggers RefillReminder (<= 5)
    take_res = client.post(
        f"/api/v1/reminders/history/{first_entry_id}/status",
        json={"status": "taken", "notes": "Taken with breakfast"},
        headers=worker_a,
    )
    assert take_res.status_code == 200, take_res.text
    take_body = take_res.json()
    assert take_body["status"] == "taken"
    assert take_body["remaining_quantity"] == 5
    assert take_body["is_low_stock"] is True

    # Verify RefillReminder exists
    refills_res = client.get("/api/v1/reminders/refills?status=open", headers=worker_a)
    assert refills_res.status_code == 200
    refills = refills_res.json()
    assert len(refills) == 1
    assert refills[0]["medicine_id"] == med_id
    assert refills[0]["remaining_quantity"] == 5

    # Mark second dose Missed -> remaining_quantity stays 5, adherence = 50%
    miss_res = client.post(
        f"/api/v1/reminders/history/{second_entry_id}/status",
        json={"status": "missed"},
        headers=worker_a,
    )
    assert miss_res.status_code == 200
    assert miss_res.json()["status"] == "missed"
    assert miss_res.json()["remaining_quantity"] == 5

    hist_res = client.get(f"/api/v1/reminders/history?medicine_id={med_id}", headers=worker_a)
    assert hist_res.status_code == 200
    adherence = hist_res.json()["adherence"]
    assert adherence["taken_count"] == 1
    assert adherence["missed_count"] == 1
    assert adherence["adherence_percentage"] == 50.0

    # Refill supply -> resolves active refill reminder automatically
    refill_res = client.post(
        f"/api/v1/reminders/medicines/{med_id}/refill",
        json={"added_quantity": 25},
        headers=worker_a,
    )
    assert refill_res.status_code == 200
    assert refill_res.json()["remaining_quantity"] == 30
    assert refill_res.json()["is_low_stock"] is False

    open_refills = client.get("/api/v1/reminders/refills?status=open", headers=worker_a).json()
    assert len(open_refills) == 0

    # Update schedule timings
    upd_res = client.put(
        f"/api/v1/reminders/medicines/{med_id}",
        json={"timings": ["09:00", "21:00"], "dosage": "850mg"},
        headers=worker_a,
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["dosage"] == "850mg"
    assert upd_res.json()["schedule"]["timings"] == ["09:00", "21:00"]

    # Clean up medicine & schedule
    del_res = client.delete(f"/api/v1/reminders/medicines/{med_id}", headers=worker_a)
    assert del_res.status_code == 200
    assert len(client.get("/api/v1/reminders/medicines", headers=worker_a).json()) == 0
