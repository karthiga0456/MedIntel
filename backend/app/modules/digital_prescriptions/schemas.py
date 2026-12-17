from datetime import date, datetime
from typing import Dict, List, Optional
from pydantic import BaseModel, Field


class DigitalPrescriptionResponse(BaseModel):
    id: str
    patient_id: str
    patient_name: str
    patient_uhid: Optional[str] = None
    user_id: Optional[str] = None
    doctor_name: str
    prescription_date: Optional[date] = None
    upload_date: datetime
    original_filename: str
    file_type: str
    mime_type: str
    file_size: int
    status: str = "active"
    notes: Optional[str] = None
    view_url: str
    download_url: str

    model_config = {"from_attributes": True}


class DigitalPrescriptionSummary(BaseModel):
    total_uploads: int = 0
    pdf_count: int = 0
    image_count: int = 0
    patient_count: int = 0


class DigitalPrescriptionListResponse(BaseModel):
    items: List[DigitalPrescriptionResponse] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    size: int = 20
    pages: int = 1
    summary: DigitalPrescriptionSummary = Field(default_factory=DigitalPrescriptionSummary)
