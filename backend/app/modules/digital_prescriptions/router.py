from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.db.models import User
from app.db.session import get_db
from app.modules.digital_prescriptions.schemas import (
    DigitalPrescriptionListResponse,
    DigitalPrescriptionResponse,
)
from app.modules.digital_prescriptions.service import digital_prescription_service

router = APIRouter()


@router.post("/upload", response_model=DigitalPrescriptionResponse)
async def upload_prescription(
    request: Request,
    file: UploadFile = File(...),
    patient_id: str = Form(...),
    doctor_name: str = Form(...),
    prescription_date: Optional[str] = Form(None),
    notes: Optional[str] = Form(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Upload a prescription file (PDF, JPG, PNG) linked to a patient."""
    content = await file.read()
    ip_address = request.client.host if request and request.client else None
    return digital_prescription_service.upload_prescription(
        db=db,
        current_user=current_user,
        patient_id=patient_id,
        doctor_name=doctor_name,
        filename=file.filename,
        content_type=file.content_type,
        content=content,
        prescription_date_str=prescription_date,
        notes=notes,
        ip_address=ip_address,
    )


@router.get("", response_model=DigitalPrescriptionListResponse)
def list_prescriptions(
    search: Optional[str] = Query(None, description="Search by patient name, doctor name, filename, or UHID"),
    patient_id: Optional[str] = Query(None),
    file_type: Optional[str] = Query(None, description="Filter by PDF, JPG, PNG, IMAGES, or ALL"),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """List digital prescriptions authorized for the current user."""
    return digital_prescription_service.list_prescriptions(
        db=db,
        current_user=current_user,
        search=search,
        patient_id=patient_id,
        file_type=file_type,
        date_from=date_from,
        date_to=date_to,
        page=page,
        size=size,
    )


@router.get("/{prescription_id}", response_model=DigitalPrescriptionResponse)
def get_prescription_detail(
    prescription_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Get details for a specific digital prescription."""
    return digital_prescription_service.get_prescription(db, prescription_id, current_user)


@router.get("/{prescription_id}/view")
def view_prescription_file(
    prescription_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Stream the prescription file inline after access-control verification."""
    ip_address = request.client.host if request and request.client else None
    file_path, meta = digital_prescription_service.get_prescription_file(
        db=db,
        prescription_id=prescription_id,
        current_user=current_user,
        action="PRESCRIPTION_VIEWED",
        ip_address=ip_address,
    )
    return FileResponse(
        path=str(file_path),
        media_type=meta.mime_type,
        headers={
            "Content-Disposition": f'inline; filename="{meta.original_filename}"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.get("/{prescription_id}/download")
def download_prescription_file(
    prescription_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Download the prescription file as an attachment after access-control verification."""
    ip_address = request.client.host if request and request.client else None
    file_path, meta = digital_prescription_service.get_prescription_file(
        db=db,
        prescription_id=prescription_id,
        current_user=current_user,
        action="PRESCRIPTION_DOWNLOADED",
        ip_address=ip_address,
    )
    return FileResponse(
        path=str(file_path),
        media_type=meta.mime_type,
        filename=meta.original_filename,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.delete("/{prescription_id}")
def delete_prescription(
    prescription_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete a digital prescription record and its stored file."""
    ip_address = request.client.host if request and request.client else None
    digital_prescription_service.delete_prescription(
        db=db,
        prescription_id=prescription_id,
        current_user=current_user,
        ip_address=ip_address,
    )
    return {"success": True, "message": "Prescription deleted successfully."}
