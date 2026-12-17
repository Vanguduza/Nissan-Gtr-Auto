import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if SWIFT_PACKAGE
@testable import GTRCustomerCore
#endif

final class AuthURLProtocol: URLProtocol, @unchecked Sendable {
    enum RequestBodyError: Error, Equatable { case missing, streamReadFailed }

    static var handler: ((URLRequest) throws -> (Int, Data))?

    /// Darwin URLSession may move a POST body into a stream before interception.
    /// Read the actual bytes in either representation so transport assertions
    /// exercise the same payload on macOS, iOS and FoundationNetworking hosts.
    static func bodyData(from request: URLRequest) throws -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { throw RequestBodyError.missing }
        stream.open()
        defer { stream.close() }
        var body = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { throw stream.streamError ?? RequestBodyError.streamReadFailed }
            if count == 0 { return body }
            body.append(contentsOf: buffer.prefix(count))
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            guard let handler = Self.handler else { throw URLError(.badServerResponse) }
            let (status, data) = try handler(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}

final class AuthTransportTests: XCTestCase {
    private func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AuthURLProtocol.self]
        return URLSession(configuration: config)
    }

    override func tearDown() { AuthURLProtocol.handler = nil; super.tearDown() }

    func testInterceptedRequestBodySupportsDataAndFoundationStreams() throws {
        let payload = try JSONSerialization.data(withJSONObject: ["refresh_token": String(repeating: "r", count: 4_096)])
        var dataRequest = URLRequest(url: URL(string: "https://example.test/auth/v1/token")!)
        dataRequest.httpBody = payload
        XCTAssertEqual(try AuthURLProtocol.bodyData(from: dataRequest), payload)

        let stream = InputStream(data: payload)
        var streamRequest = URLRequest(url: dataRequest.url!)
        streamRequest.httpBodyStream = stream
        XCTAssertNil(streamRequest.httpBody)
        XCTAssertEqual(try AuthURLProtocol.bodyData(from: streamRequest), payload)
        XCTAssertEqual(stream.streamStatus, .closed)
    }

    func testInterceptedRequestWithMissingBodyFailsExplicitly() {
        let request = URLRequest(url: URL(string: "https://example.test/auth/v1/token")!)
        XCTAssertThrowsError(try AuthURLProtocol.bodyData(from: request)) { error in
            XCTAssertEqual(error as? AuthURLProtocol.RequestBodyError, .missing)
        }
    }

    func testRefreshUsesNativeGrantAndReturnsRotatedSession() async throws {
        AuthURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/auth/v1/token")
            XCTAssertEqual(URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first?.value, "refresh_token")
            let payload = try AuthURLProtocol.bodyData(from: request)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: payload) as? [String: String])
            XCTAssertEqual(body["refresh_token"], "old-refresh")
            XCTAssertEqual(request.value(forHTTPHeaderField: "apikey"), "public-test-key")
            return (200, Data(#"{"access_token":"new-access","refresh_token":"new-refresh","expires_in":3600,"user":{"email":"customer@example.test"}}"#.utf8))
        }
        let client = try GoTrueAuthClient(supabaseURL: "https://example.test", anonKey: "public-test-key", session: session())
        let refreshed = try await client.refreshSession(refreshToken: "old-refresh")
        XCTAssertEqual(refreshed.refreshToken, "new-refresh")
        XCTAssertEqual(refreshed.expiresIn, 3600)
        XCTAssertEqual(refreshed.email, "customer@example.test")
    }

    func testRejectedNativeRefreshHasTypedRevocationError() async throws {
        AuthURLProtocol.handler = { _ in (400, Data(#"{"error":"invalid_grant"}"#.utf8)) }
        let client = try GoTrueAuthClient(supabaseURL: "https://example.test", anonKey: "public-test-key", session: session())
        do { _ = try await client.refreshSession(refreshToken: "revoked"); XCTFail() }
        catch { XCTAssertEqual(error as? AuthSessionError, .refreshRejected) }
    }

    @MainActor
    func testRPC401RetriesOnceUsingUpdatedBearer() async throws {
        var headers: [String?] = []
        AuthURLProtocol.handler = { request in
            headers.append(request.value(forHTTPHeaderField: "Authorization"))
            return headers.count == 1 ? (401, Data()) : (200, Data("[]".utf8))
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon", session: session())
        var refreshes = 0
        client.tokenProvider = { rejected in
            if rejected != nil { refreshes += 1; return "new-access" }
            return "old-access"
        }
        _ = try await client.rpc("protected_rpc")
        XCTAssertEqual(headers, ["Bearer old-access", "Bearer new-access"])
        XCTAssertEqual(refreshes, 1)
    }

    @MainActor
    func testChatWriteUsesExactThreadBodyAndRetryID() async throws {
        let thread = UUID()
        let retry = UUID()
        let message = UUID()
        AuthURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/rest/v1/rpc/post_gtr_chat_message")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer customer-fixture")
            let payload = try AuthURLProtocol.bodyData(from: request)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: payload) as? [String: String])
            XCTAssertEqual(body["p_thread_id"]?.lowercased(), thread.uuidString.lowercased())
            XCTAssertEqual(body["p_request_id"]?.lowercased(), retry.uuidString.lowercased())
            XCTAssertEqual(body["p_body"], "Hello")
            return (200, try JSONEncoder().encode(message))
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon",
            accessToken: "customer-fixture", session: session())
        let api = LiveStorefrontApi(client: client)
        let first = try await api.postChatMessage(threadId: thread, body: "Hello", requestId: retry)
        let second = try await api.postChatMessage(threadId: thread, body: "Hello", requestId: retry)
        XCTAssertEqual(first, message)
        XCTAssertEqual(second, first)
    }

    @MainActor
    func testChatWriteStatusUsesExactScopeWithoutResendingMessage() async throws {
        let thread = UUID()
        let retry = UUID()
        let message = UUID()
        var calls = 0
        AuthURLProtocol.handler = { request in
            calls += 1
            XCTAssertEqual(request.url?.path, "/rest/v1/rpc/get_gtr_chat_write_status")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer customer-fixture")
            let payload = try AuthURLProtocol.bodyData(from: request)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: payload) as? [String: String])
            XCTAssertEqual(body.keys.sorted(), ["p_request_id", "p_thread_id"])
            XCTAssertEqual(body["p_thread_id"]?.lowercased(), thread.uuidString.lowercased())
            XCTAssertEqual(body["p_request_id"]?.lowercased(), retry.uuidString.lowercased())
            return calls == 1 ? (200, try JSONEncoder().encode(message)) : (200, Data("null".utf8))
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon",
            accessToken: "customer-fixture", session: session())
        let api = LiveStorefrontApi(client: client)
        let confirmed = try await api.chatWriteStatus(threadId: thread, requestId: retry)
        let unknown = try await api.chatWriteStatus(threadId: thread, requestId: retry)
        XCTAssertEqual(confirmed, message)
        XCTAssertNil(unknown)
        XCTAssertEqual(calls, 2)
    }

    @MainActor
    func testCustomerCaseHistoryUsesExactBearerKindAndCursor() async throws {
        let actor = UUID()
        let payload = try JSONSerialization.data(withJSONObject: ["sub": actor.uuidString])
        let encoded = payload.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let token = "fixture.\(encoded).signature"
        let caseId = UUID()
        let invoice = UUID()
        let updated = "2026-12-16T11:00:00.124327+00:00"
        var calls = 0
        AuthURLProtocol.handler = { request in
            calls += 1
            XCTAssertEqual(request.url?.path, "/rest/v1/rpc/list_gtr_customer_cases")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: AuthURLProtocol.bodyData(from: request)) as? [String: Any])
            XCTAssertEqual(body["p_kind"] as? String, "return")
            XCTAssertEqual(body["p_limit"] as? Int, 25)
            if calls == 1 {
                XCTAssertEqual(body.keys.sorted(), ["p_kind", "p_limit"])
                let row: [String: Any] = ["id": caseId.uuidString, "kind": "return", "status": "requested", "updated_at": updated, "invoice_id": invoice.uuidString, "private_note": "not displayed"]
                return (200, try JSONSerialization.data(withJSONObject: [row]))
            }
            XCTAssertEqual(body["p_before_at"] as? String, updated)
            XCTAssertEqual(body["p_before_id"] as? String, caseId.uuidString.lowercased())
            return (200, Data("[]".utf8))
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon",
            accessToken: token, session: session())
        let api = LiveStorefrontApi(client: client)
        let rows = try await api.listCustomerCases(kind: .returnCase, before: nil, limit: 25)
        let row = try XCTUnwrap(rows.first)
        XCTAssertEqual(row.id, caseId)
        XCTAssertEqual(row.statusLabel, "Requested — awaiting staff review")
        XCTAssertThrowsError(try validateCustomerCases([row, row], kind: .returnCase, limit: 25))
        XCTAssertThrowsError(try validateCustomerCases([row], kind: .warranty, limit: 25))
        let next = try await api.listCustomerCases(kind: .returnCase, before: row, limit: 25)
        XCTAssertTrue(next.isEmpty)
        XCTAssertEqual(calls, 2)
    }

    @MainActor
    func testLinkedWhatsAppHistoryUsesCustomerBearerAndBoundedRpc() async throws {
        AuthURLProtocol.handler = { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer customer-fixture")
            switch request.url?.path {
            case "/rest/v1/rpc/get_my_gtr_waha_customer_link":
                return (200, Data(#"[{"state":"linked","contact_suffix":"0987","expires_at":null}]"#.utf8))
            case "/rest/v1/rpc/list_my_gtr_waha_conversation":
                let bytes = try AuthURLProtocol.bodyData(from: request)
                let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Int])
                XCTAssertEqual(body, ["p_limit": 25])
                return (200, Data(#"[{"occurred_at":"2026-12-11T10:00:00Z","direction":"support","message_text":"Oil filter fixture"}]"#.utf8))
            default:
                throw URLError(.badURL)
            }
        }
        let client = try PostgrestClient(
            supabaseURL: "https://example.test", anonKey: "anon",
            accessToken: "customer-fixture", session: session()
        )
        let api = LiveStorefrontApi(client: client)
        let linked = try await api.hasVerifiedWhatsAppLink()
        XCTAssertTrue(linked)
        let messages = try await api.listVerifiedWhatsAppMessages()
        XCTAssertEqual(messages.map(\.text), ["Oil filter fixture"])
        XCTAssertEqual(messages.map(\.direction), ["support"])
    }

    @MainActor
    func testWhatsAppLinkProofUsesCustomerBearerAndExactExpiry() async throws {
        let expiry = "2026-12-12T04:15:17.124327+00:00"
        AuthURLProtocol.handler = { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer customer-fixture")
            switch request.url?.lastPathComponent {
            case "can_start_gtr_waha_customer_link":
                return (200, Data("true".utf8))
            case "start_gtr_waha_customer_link":
                return (200, Data(#"[{"code":"GTR LINK synthetic","expires_at":"2026-12-12T04:15:17.124327+00:00"}]"#.utf8))
            case "get_my_gtr_waha_customer_link":
                return (200, Data(#"[{"state":"awaiting_confirmation","contact_suffix":"1234","expires_at":"2026-12-12T04:15:17.124327+00:00"}]"#.utf8))
            case "confirm_gtr_waha_customer_link":
                let bytes = try AuthURLProtocol.bodyData(from: request)
                let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: String])
                XCTAssertEqual(body, ["p_challenge_expires_at": expiry])
                return (200, Data("true".utf8))
            case "revoke_my_gtr_waha_customer_link":
                return (200, Data("true".utf8))
            default:
                throw URLError(.badURL)
            }
        }
        let client = try PostgrestClient(
            supabaseURL: "https://example.test", anonKey: "anon",
            accessToken: "customer-fixture", session: session()
        )
        let api = LiveStorefrontApi(client: client)
        let available = try await api.canStartWhatsAppLink()
        XCTAssertTrue(available)
        let challenge = try await api.startWhatsAppLink()
        XCTAssertEqual(challenge?.code, "GTR LINK synthetic")
        let proof = try await api.whatsappCustomerLink()
        XCTAssertEqual(proof?.state, "awaiting_confirmation")
        XCTAssertEqual(proof?.contactSuffix, "1234")
        let confirmed = try await api.confirmWhatsAppLink(expiresAt: try XCTUnwrap(proof?.expiresAt))
        XCTAssertTrue(confirmed)
        let revoked = try await api.revokeWhatsAppLink()
        XCTAssertTrue(revoked)
    }

    @MainActor
    func testSharedQuotationUsesCustomerSessionAndExactDocumentID() async throws {
        let id = UUID()
        let pdf = Data("%PDF-1.4\nfixture".utf8)
        AuthURLProtocol.handler = { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer customer-fixture")
            if request.url?.path == "/rest/v1/rpc/list_my_gtr_shared_quotations" {
                return (200, try JSONSerialization.data(withJSONObject: [[
                    "id": id.uuidString, "number": "QT-21", "currency": "USD", "total": "42.00",
                    "valid_until": "2026-12-19", "status": "issued",
                ]]))
            }
            XCTAssertEqual(request.url?.path, "/functions/v1/render-branded-doc")
            let body = try AuthURLProtocol.bodyData(from: request)
            let payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: String])
            XCTAssertEqual(payload, ["kind": "customer_quotation", "quotationId": id.uuidString.lowercased()])
            return (200, pdf)
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon",
                                        accessToken: "customer-fixture", session: session())
        let api = LiveStorefrontApi(client: client)
        let quotes = try await api.listSharedQuotations()
        XCTAssertEqual(quotes.first?.validUntil, "2026-12-19")
        XCTAssertEqual(quotes.first?.total, "42.00")
        let downloaded = try await api.downloadSharedQuotation(id: id)
        XCTAssertEqual(downloaded, pdf)
    }

    @MainActor
    func testOpaqueProductLinkResolvesStockRowAndUsesProductPhotography() async throws {
        let id = UUID()
        let uom = UUID()
        var stockLookup = false
        AuthURLProtocol.handler = { request in
            if request.url?.path == "/rest/v1/stock_items" {
                let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
                XCTAssertEqual(query.first { $0.name == "id" }?.value?.lowercased(), "eq." + id.uuidString.lowercased())
                XCTAssertNil(query.first { $0.name == "oem_part_number" })
                stockLookup = true
                return (200, try JSONSerialization.data(withJSONObject: [[
                    "id": id.uuidString, "oem_part_number": "INTERNAL-CODE", "description": "Oil filter",
                    "base_uom_id": uom.uuidString, "reorder_point": 0,
                ]]))
            }
            if request.url?.path == "/rest/v1/stock_item_images" {
                return (200, Data(#"[{"storage_path":"photos/filter.jpg"}]"#.utf8))
            }
            return (200, Data("[]".utf8))
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon", session: session())
        let api = LiveStorefrontApi(client: client)
        let product = try await api.loadCatalogProduct(oem: id.uuidString)
        XCTAssertTrue(stockLookup)
        XCTAssertEqual(product.stockItemId, id)
        XCTAssertEqual(product.oem, "INTERNAL-CODE")
        XCTAssertNil(product.diagramUrl)
        XCTAssertEqual(product.imageUrls, ["https://example.test/storage/v1/object/public/product-images/photos/filter.jpg"])
    }

    @MainActor
    func testStockIdentityRPCDoesNotSendOpaqueUUIDAsPartNumber() async throws {
        let id = UUID()
        AuthURLProtocol.handler = { request in
            XCTAssertEqual(request.url?.path, "/rest/v1/rpc/get_product_review_stats")
            let payload = try AuthURLProtocol.bodyData(from: request)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: payload) as? [String: Any])
            XCTAssertEqual(body["p_stock_item_id"] as? String, id.uuidString.lowercased())
            XCTAssertTrue(body["p_oem_part_number"] is NSNull)
            return (200, Data("[]".utf8))
        }
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon", session: session())
        let api = LiveStorefrontApi(client: client)
        let result = try await api.getProductReviewStats(stockItemId: id, oem: id.uuidString)
        XCTAssertNil(result)
    }

    @MainActor
    func testRepeated401InvalidatesBut403DoesNotRefreshOrSignOut() async throws {
        let client = try PostgrestClient(supabaseURL: "https://example.test", anonKey: "anon", session: session())
        var refreshes = 0
        var failures = 0
        client.tokenProvider = { rejected in
            if rejected != nil { refreshes += 1 }
            return rejected == nil ? "old-access" : "new-access"
        }
        client.onAuthenticationFailure = { failures += 1 }
        AuthURLProtocol.handler = { _ in (403, Data(#"{"message":"role denied"}"#.utf8)) }
        do { _ = try await client.rpc("staff_only"); XCTFail() } catch {}
        XCTAssertEqual(refreshes, 0)
        XCTAssertEqual(failures, 0)

        var attempts = 0
        AuthURLProtocol.handler = { _ in attempts += 1; return (401, Data()) }
        do { _ = try await client.rpc("expired"); XCTFail() }
        catch { XCTAssertEqual(error as? StorefrontError, .notAuthenticated) }
        XCTAssertEqual(attempts, 2)
        XCTAssertEqual(refreshes, 1)
        XCTAssertEqual(failures, 1)
    }

    @MainActor
    func testCustomerReturnSubmissionAndRecoveryUseCustomerBearerAndFailClosed() async throws {
        let actor = UUID()
        let payload = try JSONSerialization.data(withJSONObject: ["sub": actor.uuidString])
        let encoded = payload.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        let token = "fixture.\(encoded).signature"
        let invoiceId = UUID()
        let lineId = UUID()
        let requestId = UUID()
        let confirmedReturnId = UUID()

        XCTAssertThrowsError(try validateCustomerReturnLines([]))
        XCTAssertThrowsError(try validateCustomerReturnLines([
            CustomerReturnLineRequest(salesInvoiceLineId: lineId, qty: 1),
            CustomerReturnLineRequest(salesInvoiceLineId: lineId, qty: 2),
        ]))
        XCTAssertThrowsError(try validateCustomerReturnLines([
            CustomerReturnLineRequest(salesInvoiceLineId: lineId, qty: 1.1234),
        ]))
        XCTAssertThrowsError(try validateCustomerReturnLines([
            CustomerReturnLineRequest(salesInvoiceLineId: lineId, qty: 0),
        ]))

        var calls = 0
        AuthURLProtocol.handler = { request in
            calls += 1
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(token)")
            let bytes = try AuthURLProtocol.bodyData(from: request)
            let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            switch request.url?.path {
            case "/rest/v1/rpc/submit_gtr_customer_return":
                XCTAssertEqual(body["p_invoice_id"] as? String, invoiceId.uuidString.lowercased())
                XCTAssertEqual(body["p_request_id"] as? String, requestId.uuidString.lowercased())
                let lines = try XCTUnwrap(body["p_lines"] as? [[String: Any]])
                XCTAssertEqual(lines.count, 1)
                XCTAssertEqual(lines.first?["sales_invoice_line_id"] as? String, lineId.uuidString.lowercased())
                XCTAssertEqual(lines.first?["qty"] as? Double, 1.25)
                return (200, Data(#""\#(confirmedReturnId.uuidString.lowercased())""#.utf8))
            case "/rest/v1/rpc/get_gtr_customer_return_write_status":
                XCTAssertEqual(body["p_request_id"] as? String, requestId.uuidString.lowercased())
                if calls == 2 {
                    return (200, Data(#""\#(confirmedReturnId.uuidString.lowercased())""#.utf8))
                }
                return (200, Data("null".utf8))
            case "/rest/v1/rpc/abandon_gtr_customer_return_write":
                XCTAssertEqual(body["p_request_id"] as? String, requestId.uuidString.lowercased())
                if calls == 4 {
                    return (200, Data(#"{"status":"abandoned"}"#.utf8))
                }
                return (200, Data(#"{"status":"confirmed","case_id":"\#(confirmedReturnId.uuidString.lowercased())"}"#.utf8))
            default:
                throw URLError(.badURL)
            }
        }

        let client = try PostgrestClient(
            supabaseURL: "https://example.test",
            anonKey: "anon",
            accessToken: token,
            session: session()
        )
        let api = LiveStorefrontApi(client: client)
        let submitted = try await api.submitCustomerReturn(
            invoiceId: invoiceId,
            lines: [CustomerReturnLineRequest(salesInvoiceLineId: lineId, qty: 1.25)],
            requestId: requestId
        )
        XCTAssertEqual(submitted, confirmedReturnId)
        let found = try await api.getCustomerReturnWriteStatus(requestId: requestId)
        XCTAssertEqual(found, confirmedReturnId)
        let missing = try await api.getCustomerReturnWriteStatus(requestId: requestId)
        XCTAssertNil(missing)
        let abandoned = try await api.abandonCustomerReturnWrite(requestId: requestId)
        XCTAssertEqual(abandoned, .abandoned)
        let alreadyConfirmed = try await api.abandonCustomerReturnWrite(requestId: requestId)
        XCTAssertEqual(alreadyConfirmed, .confirmed(caseId: confirmedReturnId))
        XCTAssertEqual(calls, 5)
    }
}
