import UIKit

/// A normal program presents SDK overlays in a dedicated window. A child
/// program uses a clipped view and never takes over the host's key window.
struct DMPOverlayTarget {
    private weak var parent: UIView?
    let embedded: Bool

    init(in parent: UIView? = nil) {
        self.parent = parent
        self.embedded = parent != nil
    }

    /// Embedded bridge calls already checked the owner on main. Do not
    /// enqueue another UI turn in which a different guest could take over.
    func perform(_ work: @escaping () -> Void) {
        if embedded && Thread.isMainThread { work() }
        else { DispatchQueue.main.async(execute: work) }
    }

    func makeView(background: UIColor = .clear) -> UIView? {
        let view: UIView
        if embedded {
            guard let parent else { return nil }
            view = UIView(frame: parent.bounds)
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.clipsToBounds = true
            view.accessibilityIdentifier = "dimina.embedded.overlay"
            parent.addSubview(view)
        } else {
            let window: UIWindow
            if #available(iOS 13.0, *) {
                guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return nil }
                window = UIWindow(windowScene: scene)
            } else {
                window = UIWindow(frame: UIScreen.main.bounds)
            }
            window.windowLevel = .alert + 1
            let controller = UIViewController()
            controller.view.backgroundColor = .clear
            window.rootViewController = controller
            view = window
        }
        view.backgroundColor = background
        return view
    }

    func content(of view: UIView) -> UIView {
        (view as? UIWindow)?.rootViewController?.view ?? view
    }
}
