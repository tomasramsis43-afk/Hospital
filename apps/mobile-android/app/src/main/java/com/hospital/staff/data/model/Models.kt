package com.hospital.staff.data.model

import com.hospital.staff.data.net.LenientDoubleSerializer
import com.hospital.staff.data.net.LenientStringSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/*
 * Shapes of the hospital API (apps/server). Every field has a default so a record with a missing
 * column still reads; the server stays the source of truth and the app never invents values.
 */

// ---------- Errors ----------

@Serializable
data class ApiErrorEnvelope(val error: ApiErrorBody? = null)

@Serializable
data class ApiErrorBody(
    val code: String = "",
    val message: String = "",
    val details: JsonElement? = null,
    val requestId: String? = null
)

// ---------- Auth ----------

@Serializable
data class LoginRequest(val username: String, val password: String)

@Serializable
data class TwoFactorRequest(val challengeToken: String, val code: String)

@Serializable
data class ChangePasswordRequest(val currentPassword: String, val newPassword: String)

@Serializable
data class LoginResponse(
    val token: String? = null,
    val user: User? = null,
    val requires2fa: Boolean = false,
    val challengeToken: String? = null,
    val previousLoginAt: String? = null
)

@Serializable
data class MeResponse(val user: User)

@Serializable
data class User(
    val id: Long = 0,
    val username: String = "",
    val fullName: String = "",
    val roles: List<String> = emptyList(),
    val branchId: Long? = null,
    val permissions: List<String> = emptyList(),
    val twoFactorEnabled: Boolean = false,
    val mustChangePassword: Boolean = false
)

@Serializable
data class SessionInfo(
    val id: String = "",
    val current: Boolean = false,
    val ip: String? = null,
    val userAgent: String? = null,
    val createdAt: String? = null,
    val lastSeenAt: String? = null
)

@Serializable
data class ModulesView(
    val disabledModules: List<String> = emptyList(),
    val disabledScreens: List<String> = emptyList()
)

// ---------- Patients ----------

@Serializable
data class PatientHit(
    val id: Long = 0,
    val mrn: String = "",
    val fullName: String = "",
    val phone: String? = null,
    val gender: String? = null,
    val allergies: List<String> = emptyList(),
    val bloodType: String? = null
)

@Serializable
data class EmergencyContact(val name: String? = null, val phone: String? = null, val relation: String? = null)

@Serializable
data class AgeInfo(val years: Int? = null, val label: String? = null)

@Serializable
data class PatientProfile(
    val id: Long = 0,
    val mrn: String = "",
    val fullName: String = "",
    val phone: String? = null,
    val nationalId: String? = null,
    val dateOfBirth: String? = null,
    val gender: String? = null,
    val address: String? = null,
    val bloodType: String? = null,
    val allergies: List<String> = emptyList(),
    val chronicConditions: List<String> = emptyList(),
    val currentMedications: List<String> = emptyList(),
    val emergencyContact: EmergencyContact? = null,
    val age: AgeInfo? = null
)

@Serializable
data class TimelineAdmission(
    val id: Long = 0,
    val ward: String? = null,
    val bed: String? = null,
    val room: String? = null,
    val since: String? = null
)

@Serializable
data class TimelineAppointment(
    val id: Long = 0,
    val at: String = "",
    val specialty: String? = null,
    val doctor: String? = null,
    val status: String? = null
)

@Serializable
data class TimelineVitals(val at: String? = null, val values: Map<String, JsonElement> = emptyMap())

@Serializable
data class TimelineHeader(
    val lastVisitAt: String? = null,
    val nextAppointment: TimelineAppointment? = null,
    val admission: TimelineAdmission? = null,
    val criticalResults: Int = 0,
    val diagnoses: List<String> = emptyList(),
    val vitals: TimelineVitals? = null
)

@Serializable
data class TimelineEvent(
    val type: String = "",
    val at: String = "",
    val id: Long? = null,
    val visitId: Long? = null,
    val title: String = "",
    val detail: String? = null,
    val by: String? = null
)

@Serializable
data class PatientTimeline(
    val patient: PatientProfile = PatientProfile(),
    val clinical: Boolean = false,
    val header: TimelineHeader = TimelineHeader(),
    val summary: Map<String, Int?> = emptyMap(),
    val upcoming: List<TimelineAppointment> = emptyList(),
    val events: List<TimelineEvent> = emptyList()
)

@Serializable
data class BreakGlassRequest(val reason: String, val dataScope: String? = null)

// ---------- Visits, encounter, notes, orders ----------

@Serializable
data class Visit(
    val id: Long = 0,
    val visitNumber: String = "",
    val patientId: Long = 0,
    val specialty: String? = null,
    val visitType: String? = null,
    val status: String? = null,
    val queueStatus: String? = null,
    val queueNumber: Int? = null,
    val openedAt: String = "",
    val patientName: String? = null,
    val patientMrn: String? = null,
    val doctorName: String? = null
)

@Serializable
data class EncounterPatient(
    val id: Long = 0,
    val fullName: String = "",
    val mrn: String = "",
    val gender: String? = null,
    val bloodType: String? = null,
    val phone: String? = null,
    val dateOfBirth: String? = null,
    val allergies: List<String> = emptyList()
)

@Serializable
data class Encounter(
    val visit: Visit = Visit(),
    val patient: EncounterPatient = EncounterPatient(),
    val notes: List<ClinicalNote> = emptyList(),
    val orders: List<ClinicalOrder> = emptyList()
)

@Serializable
data class ClinicalNote(
    val id: Long = 0,
    val visitId: Long? = null,
    val doctorId: Long? = null,
    val doctorName: String? = null,
    val createdAt: String = "",
    val specialty: String? = null,
    val chiefComplaint: String? = null,
    val history: String? = null,
    val examination: String? = null,
    val diagnosis: List<String> = emptyList(),
    val plan: String? = null
)

@Serializable
data class NewNote(
    val visitId: Long,
    val chiefComplaint: String? = null,
    val history: String? = null,
    val examination: String? = null,
    val diagnosis: List<String> = emptyList(),
    val plan: String? = null,
    val specialty: String? = null
)

@Serializable
data class OrderItem(
    val code: String? = null,
    val name: String? = null,
    val description: String? = null
)

@Serializable
data class ClinicalOrder(
    val id: Long = 0,
    val orderType: String = "",
    val priority: String = "normal",
    val status: String = "",
    val orderedByName: String? = null,
    val items: List<OrderItem> = emptyList(),
    val notes: String? = null,
    val createdAt: String? = null
)

@Serializable
data class NewOrder(
    val visitId: Long,
    val orderType: String,
    val items: List<OrderItem>,
    val priority: String,
    val notes: String? = null
)

@Serializable
data class StatusChange(val status: String, val note: String? = null)

@Serializable
data class SpecialtyBody(val specialty: String)

// ---------- Vitals ----------

@Serializable
data class VitalRow(
    @Serializable(with = LenientStringSerializer::class) val id: String? = null,
    val source: String = "",
    val values: Map<String, @Serializable(with = LenientDoubleSerializer::class) Double?> = emptyMap(),
    val at: String = "",
    val by: String? = null,
    val note: String? = null
)

// ---------- Lab & radiology ----------

@Serializable
data class LabTest(
    val code: String? = null,
    val name: String = "",
    @Serializable(with = LenientStringSerializer::class) val value: String? = null,
    val unit: String? = null,
    val referenceRange: String? = null,
    val flag: String = "normal"
)

@Serializable
data class LabResult(
    val id: Long = 0,
    val orderId: Long? = null,
    val patientId: Long = 0,
    val version: Int? = null,
    val tests: List<LabTest> = emptyList(),
    val critical: Boolean = false,
    val status: String = "",
    val enteredByName: String? = null,
    val enteredAt: String = "",
    val verifiedByName: String? = null,
    val verifiedAt: String? = null
)

@Serializable
data class CriticalResult(
    val resultId: Long = 0,
    val orderId: Long? = null,
    val patientId: Long = 0,
    val visitId: Long? = null,
    val patientName: String = "",
    val mrn: String? = null,
    val enteredAt: String = "",
    val items: List<LabTest> = emptyList()
)

@Serializable
data class RadiologyReport(
    val id: Long = 0,
    val modality: String = "",
    val bodyPart: String? = null,
    val findings: String? = null,
    val impression: String? = null,
    val recommendation: String? = null,
    val status: String = "",
    val reportedByName: String? = null,
    val reportedAt: String = ""
)

// ---------- Prescriptions & medication administration ----------

@Serializable
data class RxAlert(
    val kind: String? = null,
    val severity: String = "",
    val message: String = ""
)

@Serializable
data class Administration(
    val status: String = "",
    val givenAt: String = "",
    val givenBy: String? = null,
    val patientScanned: Boolean = false,
    val drugScanned: Boolean = false,
    val note: String? = null
)

@Serializable
data class RxItem(
    val id: Long = 0,
    val itemId: Long? = null,
    val drugName: String = "",
    val genericName: String? = null,
    @Serializable(with = LenientStringSerializer::class) val strengthMg: String? = null,
    val doseText: String? = null,
    val route: String? = null,
    @Serializable(with = LenientStringSerializer::class) val timesPerDay: String? = null,
    @Serializable(with = LenientStringSerializer::class) val durationDays: String? = null,
    @Serializable(with = LenientStringSerializer::class) val quantity: String? = null,
    @Serializable(with = LenientStringSerializer::class) val dispensedQuantity: String? = null,
    val instructions: String? = null,
    val administrations: List<Administration> = emptyList()
)

@Serializable
data class Prescription(
    @Serializable(with = LenientStringSerializer::class) val id: String? = null,
    val rxNumber: String = "",
    val patientId: Long = 0,
    val patientName: String? = null,
    val mrn: String? = null,
    val allergies: List<String> = emptyList(),
    val visitId: Long? = null,
    val admissionId: Long? = null,
    val prescriberName: String? = null,
    val status: String = "",
    val notes: String? = null,
    val alerts: List<RxAlert> = emptyList(),
    val createdAt: String = "",
    val items: List<RxItem> = emptyList()
)

@Serializable
data class NewRxItem(
    val itemId: Long? = null,
    val drugName: String,
    val genericName: String? = null,
    val strengthMg: String? = null,
    val timesPerDay: String? = null,
    val durationDays: String? = null,
    val quantity: String? = null,
    val route: String,
    val instructions: String? = null
)

@Serializable
data class RxCheckRequest(val patientId: Long, val items: List<NewRxItem>)

@Serializable
data class NewPrescription(
    val patientId: Long,
    val visitId: Long? = null,
    val admissionId: Long? = null,
    val items: List<NewRxItem>,
    val notes: String? = null,
    val overrideReason: String? = null
)

@Serializable
data class FormularyDrug(
    val itemId: Long = 0,
    val name: String = "",
    val genericName: String? = null,
    val inStock: Boolean? = null
)

@Serializable
data class ReasonBody(val reason: String)

@Serializable
data class MarRequest(
    val prescriptionItemId: Long,
    val status: String,
    val patientBarcode: String? = null,
    val drugBarcode: String? = null,
    val note: String? = null,
    val doseText: String? = null
)

// ---------- Inpatient ----------

@Serializable
data class Bed(
    val id: Long = 0,
    val code: String = "",
    val status: String = "",
    val unitType: String? = null,
    val ward: String? = null,
    val building: String? = null,
    val floor: String? = null,
    val room: String? = null,
    val patientName: String? = null,
    val patientId: Long? = null,
    val mrn: String? = null,
    val currentAdmissionId: Long? = null
)

@Serializable
data class BedStatusBody(val status: String)

@Serializable
data class Admission(
    val id: Long = 0,
    val patientId: Long = 0,
    val visitId: Long? = null,
    val patientName: String = "",
    val mrn: String = "",
    val bedCode: String? = null,
    val ward: String? = null,
    val doctorName: String? = null,
    val diagnosis: String? = null,
    val admittedAt: String = "",
    val dischargedAt: String? = null,
    val status: String = "",
    val allergies: List<String> = emptyList(),
    val finalInvoiceId: Long? = null
)

@Serializable
data class DischargeBody(val reason: String? = null, val type: String = "discharge")

@Serializable
data class DischargeResult(val billingWarning: String? = null, val finalInvoice: InvoiceRef? = null)

@Serializable
data class InvoiceRef(val id: Long? = null, val invoiceNumber: String? = null, @Serializable(with = LenientStringSerializer::class) val total: String? = null)

@Serializable
data class NursingNote(
    val id: Long? = null,
    val nurseName: String? = null,
    val createdAt: String = "",
    val note: String = "",
    val vitals: Map<String, JsonElement> = emptyMap()
)

@Serializable
data class NewNursingNote(val note: String, val vitals: Map<String, JsonElement> = emptyMap())

@Serializable
data class HandoverItem(
    val admissionId: Long = 0,
    val patientName: String = "",
    val mrn: String? = null,
    val bed: String? = null,
    val status: String = "stable",
    val note: String = ""
)

@Serializable
data class Handover(
    val id: Long = 0,
    val shift: String = "",
    val unit: String? = null,
    val summary: String? = null,
    val items: List<HandoverItem> = emptyList(),
    val createdBy: Long? = null,
    val createdByName: String? = null,
    val createdAt: String = "",
    val acknowledgedByName: String? = null,
    val acknowledgedAt: String? = null
)

@Serializable
data class NewHandoverItem(val admissionId: Long, val status: String, val note: String)

@Serializable
data class NewHandover(val shift: String, val summary: String? = null, val items: List<NewHandoverItem>)

// ---------- Emergency ----------

@Serializable
data class ErTeamMember(
    val id: Long = 0,
    val level: String? = null,
    val levelLabel: String? = null,
    val key: String? = null,
    val name: String? = null
)

@Serializable
data class ErTicket(
    val id: Long = 0,
    val ticketNumber: String = "",
    val patientId: Long = 0,
    val visitId: Long? = null,
    val complaint: String = "",
    val triageLevel: Int? = null,
    val status: String = "",
    val vitals: Map<String, JsonElement> = emptyMap(),
    val doctorName: String? = null,
    val doctorSpecialty: String? = null,
    val createdAt: String = "",
    val closedAt: String? = null,
    val disposition: String? = null,
    val patientName: String = "",
    val mrn: String? = null,
    val allergies: List<String> = emptyList(),
    val team: List<ErTeamMember> = emptyList()
)

@Serializable
data class TriageBody(val triageLevel: Int, val vitals: Map<String, JsonElement> = emptyMap())

@Serializable
data class ErStartBody(val doctorId: Long? = null)

@Serializable
data class ErCloseBody(val status: String, val disposition: String? = null)

// ---------- Referrals ----------

@Serializable
data class Referral(
    val id: Long = 0,
    val patientId: Long = 0,
    val patientName: String? = null,
    val mrn: String? = null,
    val visitId: Long? = null,
    val fromDoctorName: String? = null,
    val toSpecialty: String? = null,
    val toDoctorName: String? = null,
    val externalFacility: String? = null,
    val urgency: String = "routine",
    val reason: String = "",
    val status: String = "",
    val responseNote: String? = null,
    val respondedByName: String? = null,
    val createdAt: String = ""
)

@Serializable
data class NewReferral(
    val visitId: Long,
    val toSpecialty: String? = null,
    val externalFacility: String? = null,
    val urgency: String,
    val reason: String
)

// ---------- Appointments ----------

@Serializable
data class Appointment(
    val id: Long = 0,
    val patientId: Long = 0,
    val specialty: String? = null,
    val doctorId: Long? = null,
    val doctorEmployeeId: Long? = null,
    val scheduledAt: String = "",
    val endsAt: String? = null,
    val status: String = "",
    val notes: String? = null,
    val patientName: String? = null,
    val patientMrn: String? = null,
    val doctorName: String? = null
)

// ---------- Operating rooms ----------

@Serializable
data class Surgery(
    val id: Long = 0,
    val patientId: Long = 0,
    val patientName: String = "",
    val mrn: String? = null,
    val allergies: List<String> = emptyList(),
    val roomCode: String? = null,
    val surgeonName: String? = null,
    val procedureName: String = "",
    val anesthesiaType: String? = null,
    val scheduledAt: String = "",
    val endsAt: String? = null,
    val status: String = "",
    val checklist: Map<String, JsonElement> = emptyMap(),
    val cancelReason: String? = null
)

@Serializable
data class ChecklistBody(val stage: String, val items: List<String>)
