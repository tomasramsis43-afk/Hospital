package com.hospital.staff.data.repo

import com.hospital.staff.data.model.LoginRequest
import com.hospital.staff.data.net.ApiException
import com.hospital.staff.data.net.AppJson
import com.hospital.staff.data.net.HospitalApi
import com.hospital.staff.data.net.SessionInterceptor
import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

/** The client as AppContainer builds it, pointed at a fake hospital server. */
class ApiClientTest {
    private val server = MockWebServer()
    private var token: String? = "tok-1"
    private var unauthorized = 0
    private lateinit var api: HospitalApi
    private lateinit var repo: ClinicalRepository

    @Before fun setUp() {
        server.start()
        val http = OkHttpClient.Builder()
            .addInterceptor(SessionInterceptor({ server.url("/") }, { token }, { unauthorized++ }, "HospitalStaff-Android/test"))
            .build()
        api = Retrofit.Builder().baseUrl(SessionInterceptor.PLACEHOLDER).client(http)
            .addConverterFactory(AppJson.asConverterFactory("application/json".toMediaType()))
            .build().create(HospitalApi::class.java)
        repo = ClinicalRepository(api)
    }

    @After fun tearDown() = server.shutdown()

    private fun json(body: String, code: Int = 200) = server.enqueue(MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body))

    @Test fun `requests go to the chosen server under api with the bearer token`() = runTest {
        json("""[{"id":1,"visitNumber":"V-1","patientId":2,"openedAt":"2026-12-15T08:00:00Z","queueStatus":"waiting"}]""")
        val visits = repo.openVisits(mine = true).getOrThrow()
        assertEquals("V-1", visits.single().visitNumber)
        val req = server.takeRequest()
        assertEquals("/api/visits/open?mine=1&limit=100", req.path)
        assertEquals("Bearer tok-1", req.getHeader("Authorization"))
        assertEquals("HospitalStaff-Android/test", req.getHeader("User-Agent"))
        assertTrue(req.getHeader("X-Request-Id")!!.isNotBlank())
    }

    @Test fun `sign-in sends no token and a refused sign-in does not end any session`() = runTest {
        json("""{"error":{"code":"INVALID_CREDENTIALS","message":"بيانات الدخول غير صحيحة"}}""", 401)
        val r = runCatching { api.login(LoginRequest("dr1", "x")) }
        val req = server.takeRequest()
        assertNull(req.getHeader("Authorization"))
        assertNull(req.getHeader(SessionInterceptor.NO_AUTH))
        assertTrue(ApiException.from(r.exceptionOrNull()!!) is ApiException.Unauthorized)
        assertEquals(0, unauthorized)
    }

    @Test fun `a rejected token ends the session`() = runTest {
        json("""{"error":{"code":"UNAUTHORIZED","message":"انتهت الجلسة"}}""", 401)
        val r = repo.beds()
        assertTrue(r.exceptionOrNull() is ApiException.Unauthorized)
        assertEquals(1, unauthorized)
    }

    @Test fun `a scanned MRN is looked up exactly first`() = runTest {
        json("""[{"id":9,"mrn":"MRN-000009","fullName":"مريض"}]""")
        val hits = repo.findPatients("MRN-000009").getOrThrow()
        assertEquals(9L, hits.single().id)
        assertEquals("/api/patients?mrn=MRN-000009&limit=25", server.takeRequest().path)
    }

    @Test fun `server errors keep the hospital's own message`() = runTest {
        json("""{"error":{"code":"CONFLICT","message":"الوصفة ملغاة أو منتهية"}}""", 409)
        val e = repo.administer(com.hospital.staff.data.model.MarRequest(1, "given")).exceptionOrNull() as ApiException.Server
        assertEquals(409, e.status)
        assertEquals("الوصفة ملغاة أو منتهية", e.serverMessage)
    }

    @Test fun `no network is reported as such`() = runTest {
        server.shutdown()
        assertTrue(repo.beds().exceptionOrNull() is ApiException.Network)
    }
}
