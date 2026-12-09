package co.zw.nissangtr.bridges.maps

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import java.net.HttpURLConnection
import java.net.URI
import kotlin.math.roundToInt

/**
 * Driving-route client for an OSRM-compatible endpoint. The public demo default
 * is for debug/development; the application release gate requires configured HTTPS.
 */
class DirectionsRouteFetcher(
    private val baseUrl: String = DEFAULT_ROUTING_BASE_URL,
    private val connectTimeoutMs: Int = 12_000,
    private val readTimeoutMs: Int = 12_000,
) {
    suspend fun fetchDrivingRoute(
        origin: MapLatLng,
        destination: MapLatLng,
        waypoints: List<MapLatLng> = emptyList(),
    ): RouteFetchResult = withContext(Dispatchers.IO) {
        try {
            val points = listOf(origin) + waypoints + destination
            require(points.size <= 100) { "Too many route coordinates" }
            val root = URI(baseUrl.trim().trimEnd('/'))
            require(root.scheme in setOf("http", "https") && root.host != null &&
                root.userInfo == null && root.query == null && root.fragment == null) {
                "Invalid routing endpoint"
            }
            val coordinates = points.joinToString(";") { "${it.longitude},${it.latitude}" }
            val url = URI("$root/$coordinates?overview=full&geometries=geojson&steps=false").toURL()
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                instanceFollowRedirects = false
                requestMethod = "GET"
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "NissanGTRAuto-Android/1.0")
            }
            try {
                val status = conn.responseCode
                if (status !in 200..299) {
                    return@withContext RouteFetchResult.Failed("Routing HTTP $status")
                }
                val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                    val result = StringBuilder()
                    val buffer = CharArray(4096)
                    while (true) {
                        val count = reader.read(buffer)
                        if (count < 0) break
                        require(result.length + count <= MAX_BODY) { "Routing response too large" }
                        result.append(buffer, 0, count)
                    }
                    result.toString()
                }
                parseDirectionsJson(body)
            } finally {
                conn.disconnect()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            RouteFetchResult.Failed("Routing request failed")
        }
    }

    companion object {
        const val DEFAULT_ROUTING_BASE_URL =
            "https://router.project-osrm.org/route/v1/driving"
        private const val MAX_BODY = 8 * 1024 * 1024
        private const val MAX_POINTS = 100_000

        private fun numeric(value: JsonElement?): Double {
            val primitive = value as? JsonPrimitive ?: error("Invalid numeric field")
            require(!primitive.isString)
            return primitive.doubleOrNull?.takeIf { it.isFinite() } ?: error("Invalid numeric field")
        }

        private fun metric(value: JsonElement?): Int {
            val number = numeric(value)
            require(number in 0.0..Int.MAX_VALUE.toDouble())
            return number.roundToInt()
        }

        /** Parse only the first complete route, never values from nested legs or later routes. */
        fun parseDirectionsJson(body: String): RouteFetchResult {
            return try {
                require(body.length <= MAX_BODY)
                val root = Json.parseToJsonElement(body).jsonObject
                val code = root["code"]?.jsonPrimitive?.contentOrNull
                if (code != "Ok") {
                    val message = root["message"]?.jsonPrimitive?.contentOrNull
                    return RouteFetchResult.Failed("Routing: ${(message ?: code ?: "UNKNOWN").take(160)}")
                }
                val route = root.getValue("routes").jsonArray.first().jsonObject
                val geometry = route.getValue("geometry").jsonObject
                val type = geometry["type"]
                require(type == null || (type is JsonPrimitive && type.isString && type.content == "LineString"))
                val coordinates = geometry.getValue("coordinates").jsonArray
                require(coordinates.size in 2..MAX_POINTS)
                val points = coordinates.map { value ->
                    val pair = value.jsonArray
                    require(pair.size == 2)
                    MapLatLng(numeric(pair[1]), numeric(pair[0]))
                }
                RouteFetchResult.Ok(
                    DrivingRoute(
                        points = points,
                        distanceMeters = metric(route["distance"]),
                        durationSeconds = metric(route["duration"]),
                        summary = "OSRM",
                    ),
                )
            } catch (_: Exception) {
                RouteFetchResult.Failed("Routing: invalid or incomplete response")
            }
        }
    }
}

