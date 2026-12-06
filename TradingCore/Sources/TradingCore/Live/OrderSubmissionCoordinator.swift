import Foundation

/// Submits one live order safely. One coordinator exists per reviewed order ticket and keeps the same client order ID
/// for its whole life, so:
///
/// - Double taps can't send twice: `submit()` is ignored while a submission is in flight or after it succeeded.
/// - If the connection drops mid-submission, the outcome is *unknown*. The coordinator asks the broker (via the backend)
///   for an order with this client order ID before anything else. If one exists, it is shown as placed. Only when the
///   broker confirms there is no such order does a retry become possible — with the same client order ID, which the
///   backend and broker also de-duplicate on.
@MainActor
public final class OrderSubmissionCoordinator {
    public enum Phase: Equatable, Sendable {
        case ready
        case submitting
        case submitted(LiveOrderStatus)
        case rejected(String)
        case outcomeUnknown(String)
        case reconciling
        case safeToRetry
    }

    public let payload: LiveOrderPayload
    public private(set) var phase: Phase = .ready {
        didSet { onChange?(phase) }
    }
    /// How many times the order was actually sent to the backend.
    public private(set) var sendCount = 0
    public var onChange: ((Phase) -> Void)?

    private let service: LiveBrokerService
    private let confirmationChecks: Int
    private let checkDelay: Duration

    /// - Parameters:
    ///   - confirmationChecks: how many times to look the order up before concluding it does not exist
    ///     (brokers can take a moment to show a just-accepted order).
    public init(payload: LiveOrderPayload, service: LiveBrokerService, confirmationChecks: Int = 3,
                checkDelay: Duration = .seconds(1)) {
        self.payload = payload
        self.service = service
        self.confirmationChecks = max(1, confirmationChecks)
        self.checkDelay = checkDelay
    }

    public var canSubmit: Bool { phase == .ready || phase == .safeToRetry }

    public func submit() async {
        guard canSubmit else { return }
        phase = .submitting
        sendCount += 1
        do {
            let status = try await service.placeOrder(payload)
            phase = status.state == .rejected ? .rejected(status.message ?? "Rejected by broker") : .submitted(status)
        } catch let error as BrokerError where error.outcomeIsUnknown {
            phase = .outcomeUnknown(error.localizedDescription)
            await reconcile()
        } catch let error as BrokerError {
            phase = .rejected(error.localizedDescription)
        } catch {
            phase = .outcomeUnknown(error.localizedDescription)
            await reconcile()
        }
    }

    /// Asks the broker whether the order exists. Moves to `.submitted` if found, `.safeToRetry` if the broker confirms
    /// it has no such order, or stays in `.outcomeUnknown` if the broker can't be reached.
    public func reconcile() async {
        guard case .outcomeUnknown = phase else { return }
        phase = .reconciling
        for attempt in 1...confirmationChecks {
            do {
                if let status = try await service.orderStatus(clientOrderID: payload.clientOrderID, market: payload.market) {
                    phase = .submitted(status)
                    return
                }
            } catch {
                phase = .outcomeUnknown("Couldn't confirm the order with the broker (\(error.localizedDescription)). Check again before retrying.")
                return
            }
            if attempt < confirmationChecks { try? await Task.sleep(for: checkDelay) }
        }
        phase = .safeToRetry
    }
}
