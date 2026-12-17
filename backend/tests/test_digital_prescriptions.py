"""
Tests for Digital Prescription Management module:
- Authentication & cross-user access control (401 / 403)
- File validation (PDF, JPG, PNG magic bytes, empty, unsupported, spoofed content)
- Upload, listing, search, filtering, inline view, download, and deletion
"""
import io
import pathlib
import uuid

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.db.session import init_db
from app.main import app


def _make_png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), color=(0, 200, 255)).save(buf, format="PNG")
    return buf.getvalue()


def _make_jpg_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), color=(255, 120, 0)).save(buf, format="JPEG")
    return buf.getvalue()


def _make_pdf_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (100, 100), color=(255, 255, 255)).save(buf, format="PDF")
    return buf.getvalue()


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


def test_digital_prescription_auth_required(client):
    assert client.get("/api/v1/prescriptions").status_code == 401
    assert client.get("/api/v1/prescriptions", headers={"Authorization": "Bearer medintel-open-access-token"}).status_code == 401
    assert client.post("/api/v1/prescriptions/upload").status_code == 401


def test_digital_prescription_file_validation(client):
    headers = _register_and_login(client, f"rxval_{uuid.uuid4().hex[:8]}@medintel.gov")
    pt_res = client.post(
        "/api/v1/patients",
        json={"name": "Rx Validation Patient", "age": 41, "gender": "FEMALE", "village": "Pollachi"},
        headers=headers,
    )
    assert pt_res.status_code == 200
    patient_id = pt_res.json()["id"]

    # 1. Unsupported extension
    res_txt = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("script.txt", b"hello world", "text/plain")},
        data={"patient_id": patient_id, "doctor_name": "Dr. Kavitha"},
        headers=headers,
    )
    assert res_txt.status_code == 400

    # 2. Empty file
    res_empty = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("empty.png", b"", "image/png")},
        data={"patient_id": patient_id, "doctor_name": "Dr. Kavitha"},
        headers=headers,
    )
    assert res_empty.status_code == 400

    # 3. Spoofed PNG (HTML payload renamed to .png)
    res_spoof = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("evil.png", b"<script>alert(1)</script>", "image/png")},
        data={"patient_id": patient_id, "doctor_name": "Dr. Kavitha"},
        headers=headers,
    )
    assert res_spoof.status_code == 400

    # 4. Fake PDF missing %PDF- header
    res_bad_pdf = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("fake.pdf", b"NOT A REAL PDF", "application/pdf")},
        data={"patient_id": patient_id, "doctor_name": "Dr. Kavitha"},
        headers=headers,
    )
    assert res_bad_pdf.status_code == 400

    # 5. Non-existent patient
    res_bad_pt = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("rx.png", _make_png_bytes(), "image/png")},
        data={"patient_id": "non-existent-patient-id", "doctor_name": "Dr. Kavitha"},
        headers=headers,
    )
    assert res_bad_pt.status_code == 404


def test_digital_prescription_crud_and_access_control(client):
    worker_a_headers = _register_and_login(client, f"rx_a_{uuid.uuid4().hex[:8]}@medintel.gov")
    worker_b_headers = _register_and_login(client, f"rx_b_{uuid.uuid4().hex[:8]}@medintel.gov")
    admin_res = client.post(
        "/api/v1/auth/login",
        data={"username": "admin@medintel.gov", "password": "adminpassword"},
    )
    assert admin_res.status_code == 200
    admin_headers = {"Authorization": f"Bearer {admin_res.json()['access_token']}"}

    pt_res = client.post(
        "/api/v1/patients",
        json={"name": "Ananya Iyer", "age": 32, "gender": "FEMALE", "village": "Sulur"},
        headers=worker_a_headers,
    )
    assert pt_res.status_code == 200
    patient_id = pt_res.json()["id"]

    png_bytes = _make_png_bytes()
    jpg_bytes = _make_jpg_bytes()
    pdf_bytes = _make_pdf_bytes()

    # Upload PNG, JPG, PDF as Worker A
    up_png = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("rx_scan_1.png", png_bytes, "image/png")},
        data={
            "patient_id": patient_id,
            "doctor_name": "Dr. Sundar Rajan",
            "prescription_date": "2026-12-17",
            "notes": "Take after meals",
        },
        headers=worker_a_headers,
    )
    assert up_png.status_code == 200, up_png.text
    png_data = up_png.json()
    assert png_data["file_type"] == "PNG"
    assert png_data["patient_name"] == "Ananya Iyer"
    assert png_data["doctor_name"] == "Dr. Sundar Rajan"

    up_jpg = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("rx_scan_2.jpg", jpg_bytes, "image/jpeg")},
        data={"patient_id": patient_id, "doctor_name": "Dr. Lakshmi"},
        headers=worker_a_headers,
    )
    assert up_jpg.status_code == 200, up_jpg.text
    assert up_jpg.json()["file_type"] == "JPG"

    up_pdf = client.post(
        "/api/v1/prescriptions/upload",
        files={"file": ("rx_doc.pdf", pdf_bytes, "application/pdf")},
        data={"patient_id": patient_id, "doctor_name": "Dr. Sundar Rajan"},
        headers=worker_a_headers,
    )
    assert up_pdf.status_code == 200, up_pdf.text
    pdf_id = up_pdf.json()["id"]

    # List & Filter as Worker A
    list_all = client.get("/api/v1/prescriptions", headers=worker_a_headers)
    assert list_all.status_code == 200
    body = list_all.json()
    assert body["total"] == 3
    assert body["summary"]["pdf_count"] == 1
    assert body["summary"]["image_count"] == 2

    list_pdf = client.get("/api/v1/prescriptions?file_type=PDF", headers=worker_a_headers)
    assert list_pdf.status_code == 200
    assert list_pdf.json()["total"] == 1

    list_search = client.get("/api/v1/prescriptions?search=Lakshmi", headers=worker_a_headers)
    assert list_search.status_code == 200
    assert list_search.json()["total"] == 1

    # View & Download as Worker A
    view_res = client.get(f"/api/v1/prescriptions/{pdf_id}/view", headers=worker_a_headers)
    assert view_res.status_code == 200
    assert view_res.headers.get("x-content-type-options") == "nosniff"
    assert "inline" in view_res.headers.get("content-disposition", "")
    assert view_res.content == pdf_bytes

    dl_res = client.get(f"/api/v1/prescriptions/{png_data['id']}/download", headers=worker_a_headers)
    assert dl_res.status_code == 200
    assert "attachment" in dl_res.headers.get("content-disposition", "")
    assert dl_res.content == png_bytes

    # Access Control: Worker B cannot list, view, download, or delete Worker A's prescriptions
    b_list = client.get("/api/v1/prescriptions", headers=worker_b_headers)
    assert b_list.status_code == 200
    assert b_list.json()["total"] == 0

    assert client.get(f"/api/v1/prescriptions/{pdf_id}", headers=worker_b_headers).status_code == 403
    assert client.get(f"/api/v1/prescriptions/{pdf_id}/view", headers=worker_b_headers).status_code == 403
    assert client.get(f"/api/v1/prescriptions/{pdf_id}/download", headers=worker_b_headers).status_code == 403
    assert client.delete(f"/api/v1/prescriptions/{pdf_id}", headers=worker_b_headers).status_code == 403

    # Admin can view Worker A's prescription
    assert client.get(f"/api/v1/prescriptions/{pdf_id}", headers=admin_headers).status_code == 200

    # Delete as Worker A removes DB record and physical file
    del_res = client.delete(f"/api/v1/prescriptions/{pdf_id}", headers=worker_a_headers)
    assert del_res.status_code == 200
    assert client.get(f"/api/v1/prescriptions/{pdf_id}", headers=worker_a_headers).status_code == 404

    # Clean up remaining test uploads
    client.delete(f"/api/v1/prescriptions/{png_data['id']}", headers=worker_a_headers)
    client.delete(f"/api/v1/prescriptions/{up_jpg.json()['id']}", headers=worker_a_headers)
    assert pathlib.Path("./data/uploads/prescriptions").exists()
