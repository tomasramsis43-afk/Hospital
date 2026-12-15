package com.hospital.staff.data.repo

import com.hospital.staff.data.net.ApiException
import kotlinx.coroutines.CancellationException

/** Runs one API call and turns any failure into an [ApiException]; cancellation still cancels. */
suspend fun <T> apiCall(block: suspend () -> T): Result<T> = try {
    Result.success(block())
} catch (e: CancellationException) {
    throw e
} catch (t: Throwable) {
    Result.failure(ApiException.from(t))
}
