package co.zw.nissangtr.bridges.maps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectionsRouteFetcherParseTest {

    @Test
    fun parse_okRoute() {
        val json = """
            {
              "code": "Ok",
              "routes": [{
                "distance": 1000.4,
                "duration": 120.8,
                "geometry": {
                  "type": "LineString",
                  "coordinates": [[31.05,-17.83],[31.06,-17.84],[31.07,-17.85]]
                }
              }]
            }
        """.trimIndent()
        val result = DirectionsRouteFetcher.parseDirectionsJson(json)
        assertTrue(result is RouteFetchResult.Ok)
        val route = (result as RouteFetchResult.Ok).route
        assertEquals(3, route.points.size)
        assertEquals(1000, route.distanceMeters)
        assertEquals(121, route.durationSeconds)
        assertEquals("OSRM", route.summary)
    }

    @Test
    fun parse_noRoute() {
        val json = """{"code":"NoRoute","message":"No route found"}"""
        val result = DirectionsRouteFetcher.parseDirectionsJson(json)
        assertTrue(result is RouteFetchResult.Failed)
        assertTrue((result as RouteFetchResult.Failed).message.contains("No route found"))
    }

    private val geometry = """{"type":"LineString","coordinates":[[31.05,-17.83],[31.06,-17.84]]}"""
    private fun result(route: String): RouteFetchResult =
        DirectionsRouteFetcher.parseDirectionsJson("""{"code":"Ok","routes":[$route]}""")

    @Test
    fun parse_rejectsIncompleteOrNestedMetrics() {
        val valid = """{"distance":1000,"duration":120,"geometry":$geometry}"""
        val invalid = listOf(
            """{"geometry":$geometry,"legs":[{"distance":100,"duration":20}]}""",
            """{"distance":-1,"duration":120,"geometry":$geometry}""",
            """{"distance":"100","duration":120,"geometry":$geometry}""",
            """{"distance":2147483648,"duration":120,"geometry":$geometry}""",
        )
        invalid.forEach { route ->
            assertTrue(result(route) is RouteFetchResult.Failed)
            assertTrue(result("$route,$valid") is RouteFetchResult.Failed)
        }
    }

    @Test
    fun parse_rejectsInvalidGeometryRatherThanSkippingCoordinates() {
        listOf("[]", "[[31,-17]]", "[[31,-17],[181,0]]", "[[31,-17],[31,-91]]", """[[31,-17],["31",-17]]""").forEach { points ->
            assertTrue(result("""{"distance":10,"duration":5,"geometry":{"coordinates":$points}}""") is RouteFetchResult.Failed)
        }
    }

    @Test
    fun parse_validZeroRouteAndInvalidDocuments() {
        val zero = result("""{"distance":0,"duration":0,"geometry":$geometry}""")
        assertTrue(zero is RouteFetchResult.Ok)
        assertEquals(0, (zero as RouteFetchResult.Ok).route.distanceMeters)
        listOf("{", "null", """{"code":"Ok","routes":[]}""").forEach {
            assertTrue(DirectionsRouteFetcher.parseDirectionsJson(it) is RouteFetchResult.Failed)
        }
    }
}
