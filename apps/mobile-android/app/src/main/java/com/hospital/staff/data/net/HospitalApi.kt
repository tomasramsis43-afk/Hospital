package com.hospital.staff.data.net

import com.hospital.staff.data.model.Admission
import com.hospital.staff.data.model.Appointment
import com.hospital.staff.data.model.Bed
import com.hospital.staff.data.model.BedStatusBody
import com.hospital.staff.data.model.BreakGlassRequest
import com.hospital.staff.data.model.ChangePasswordRequest
import com.hospital.staff.data.model.ChecklistBody
import com.hospital.staff.data.model.ClinicalNote
import com.hospital.staff.data.model.CriticalResult
import com.hospital.staff.data.model.DischargeBody
import com.hospital.staff.data.model.DischargeResult
import com.hospital.staff.data.model.Encounter
import com.hospital.staff.data.model.ErCloseBody
import com.hospital.staff.data.model.ErStartBody
import com.hospital.staff.data.model.ErTicket
import com.hospital.staff.data.model.FormularyDrug
import com.hospital.staff.data.model.Handover
import com.hospital.staff.data.model.LabResult
import com.hospital.staff.data.model.LoginRequest
import com.hospital.staff.data.model.LoginResponse
import com.hospital.staff.data.model.MarRequest
import com.hospital.staff.data.model.MeResponse
import com.hospital.staff.data.model.ModulesView
import com.hospital.staff.data.model.NewHandover
import com.hospital.staff.data.model.NewNote
import com.hospital.staff.data.model.NewNursingNote
import com.hospital.staff.data.model.NewOrder
import com.hospital.staff.data.model.NewPrescription
import com.hospital.staff.data.model.NewReferral
import com.hospital.staff.data.model.NursingNote
import com.hospital.staff.data.model.PatientHit
import com.hospital.staff.data.model.PatientProfile
import com.hospital.staff.data.model.PatientTimeline
import com.hospital.staff.data.model.Prescription
import com.hospital.staff.data.model.RadiologyReport
import com.hospital.staff.data.model.ReasonBody
import com.hospital.staff.data.model.Referral
import com.hospital.staff.data.model.RxAlert
import com.hospital.staff.data.model.RxCheckRequest
import com.hospital.staff.data.model.SessionInfo
import com.hospital.staff.data.model.SpecialtyBody
import com.hospital.staff.data.model.StatusChange
import com.hospital.staff.data.model.Surgery
import com.hospital.staff.data.model.TriageBody
import com.hospital.staff.data.model.TwoFactorRequest
import com.hospital.staff.data.model.Visit
import com.hospital.staff.data.model.VitalRow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/**
 * The same /api the hospital's web screens use (apps/server/src/routes). The server checks every
 * permission and branch; the app only hides what the account cannot do.
 */
interface HospitalApi {
    // ---------- Auth ----------
    @POST("auth/login")
    suspend fun login(@Body body: LoginRequest, @Header(SessionInterceptor.NO_AUTH) noAuth: String = "1"): LoginResponse

    @POST("auth/2fa/verify")
    suspend fun verify2fa(@Body body: TwoFactorRequest, @Header(SessionInterceptor.NO_AUTH) noAuth: String = "1"): LoginResponse

    @GET("auth/me")
    suspend fun me(): MeResponse

    @POST("auth/logout")
    suspend fun logout(@Body body: JsonObject = JsonObject(emptyMap())): JsonElement

    /** Answers with a new token: changing the password revokes every earlier one, this device's included. */
    @POST("auth/password")
    suspend fun changePassword(@Body body: ChangePasswordRequest): LoginResponse

    @GET("auth/sessions")
    suspend fun sessions(): List<SessionInfo>

    @POST("auth/sessions/end-others")
    suspend fun endOtherSessions(@Body body: JsonObject = JsonObject(emptyMap())): JsonElement

    @GET("modules")
    suspend fun modules(): ModulesView

    @GET("specialties")
    suspend fun specialties(): List<String>

    // ---------- Patients ----------
    @GET("patients")
    suspend fun findPatients(@Query("q") q: String?, @Query("mrn") mrn: String? = null, @Query("limit") limit: Int = 25): List<PatientHit>

    @GET("patients/{id}")
    suspend fun patient(@Path("id") id: Long): PatientProfile

    @GET("patients/{id}/timeline")
    suspend fun timeline(@Path("id") id: Long): PatientTimeline

    @GET("patients/{id}/notes")
    suspend fun patientNotes(@Path("id") id: Long, @Query("limit") limit: Int = 30): List<ClinicalNote>

    @GET("patients/{id}/vitals")
    suspend fun patientVitals(@Path("id") id: Long, @Query("limit") limit: Int = 40): List<VitalRow>

    @GET("patients/{id}/lab-results")
    suspend fun labResults(@Path("id") id: Long, @Query("limit") limit: Int = 30): List<LabResult>

    @GET("patients/{id}/radiology-reports")
    suspend fun radiologyReports(@Path("id") id: Long, @Query("limit") limit: Int = 30): List<RadiologyReport>

    @POST("patients/{id}/break-glass")
    suspend fun breakGlass(@Path("id") id: Long, @Body body: BreakGlassRequest): JsonElement

    // ---------- Clinic: queue and encounter ----------
    @GET("visits/open")
    suspend fun openVisits(@Query("mine") mine: String?, @Query("limit") limit: Int = 100): List<Visit>

    @POST("visits/queue/call-next")
    suspend fun callNext(@Body body: SpecialtyBody): Visit

    @GET("visits/{id}/encounter")
    suspend fun encounter(@Path("id") id: Long): Encounter

    @POST("visits/{id}/complete")
    suspend fun completeVisit(@Path("id") id: Long, @Body body: JsonObject = JsonObject(emptyMap())): JsonElement

    @POST("visits/{id}/vitals")
    suspend fun recordVitals(@Path("id") id: Long, @Body body: JsonObject): JsonElement

    @POST("emr/notes")
    suspend fun createNote(@Body body: NewNote): ClinicalNote

    @POST("emr/orders")
    suspend fun createOrder(@Body body: NewOrder): JsonElement

    @POST("orders/{id}/status")
    suspend fun orderStatus(@Path("id") id: Long, @Body body: StatusChange): JsonElement

    @POST("referrals")
    suspend fun createReferral(@Body body: NewReferral): Referral

    @GET("referrals")
    suspend fun referrals(@Query("inbox") inbox: String? = "1"): List<Referral>

    @POST("referrals/{id}/status")
    suspend fun referralStatus(@Path("id") id: Long, @Body body: StatusChange): JsonElement

    // ---------- Prescriptions & MAR ----------
    @GET("prescriptions")
    suspend fun prescriptions(@Query("patientId") patientId: Long, @Query("limit") limit: Int = 20): List<Prescription>

    @GET("prescriptions/formulary")
    suspend fun formulary(@Query("q") q: String): List<FormularyDrug>

    @POST("prescriptions/check")
    suspend fun checkPrescription(@Body body: RxCheckRequest): List<RxAlert>

    @POST("prescriptions")
    suspend fun createPrescription(@Body body: NewPrescription): Prescription

    @POST("prescriptions/{id}/cancel")
    suspend fun cancelPrescription(@Path("id") id: String, @Body body: ReasonBody): JsonElement

    @GET("prescriptions/mar")
    suspend fun mar(@Query("patientId") patientId: Long): List<Prescription>

    @POST("prescriptions/mar")
    suspend fun administer(@Body body: MarRequest): JsonElement

    // ---------- Lab alerts ----------
    @GET("lab/critical/pending")
    suspend fun criticalResults(): List<CriticalResult>

    // ---------- Inpatient ----------
    @GET("beds")
    suspend fun beds(): List<Bed>

    @POST("beds/{id}/status")
    suspend fun bedStatus(@Path("id") id: Long, @Body body: BedStatusBody): JsonElement

    @GET("admissions")
    suspend fun admissions(@Query("status") status: String = "active"): List<Admission>

    @GET("admissions/{id}")
    suspend fun admission(@Path("id") id: Long): Admission

    @POST("admissions/{id}/discharge")
    suspend fun discharge(@Path("id") id: Long, @Body body: DischargeBody): DischargeResult

    @GET("admissions/{id}/notes")
    suspend fun nursingNotes(@Path("id") id: Long): List<NursingNote>

    @POST("admissions/{id}/notes")
    suspend fun addNursingNote(@Path("id") id: Long, @Body body: NewNursingNote): JsonElement

    @GET("handovers")
    suspend fun handovers(@Query("limit") limit: Int = 10): List<Handover>

    @POST("handovers")
    suspend fun createHandover(@Body body: NewHandover): JsonElement

    @POST("handovers/{id}/acknowledge")
    suspend fun acknowledgeHandover(@Path("id") id: Long, @Body body: JsonObject = JsonObject(emptyMap())): JsonElement

    // ---------- Emergency ----------
    @GET("er/tickets")
    suspend fun erTickets(@Query("status") status: String = "active"): List<ErTicket>

    @GET("er/tickets/{id}")
    suspend fun erTicket(@Path("id") id: Long): ErTicket

    @POST("er/tickets/{id}/triage")
    suspend fun triage(@Path("id") id: Long, @Body body: TriageBody): JsonElement

    @POST("er/tickets/{id}/start")
    suspend fun startTreatment(@Path("id") id: Long, @Body body: ErStartBody): JsonElement

    @POST("er/tickets/{id}/close")
    suspend fun closeTicket(@Path("id") id: Long, @Body body: ErCloseBody): JsonElement

    // ---------- Appointments ----------
    @GET("appointments")
    suspend fun appointments(@Query("date") date: String, @Query("limit") limit: Int = 200): List<Appointment>

    // ---------- Operating rooms ----------
    @GET("surgeries")
    suspend fun surgeries(@Query("date") date: String?): List<Surgery>

    @GET("surgeries/{id}")
    suspend fun surgery(@Path("id") id: Long): Surgery

    @POST("surgeries/{id}/checklist")
    suspend fun signChecklist(@Path("id") id: Long, @Body body: ChecklistBody): JsonElement
}
