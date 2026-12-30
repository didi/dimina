import UIKit

/// The host owns the surrounding UI. All page pushes, including a guest mini
/// program's pages, stay in this child navigation controller.
final class DMPEmbeddedNavigationController: UINavigationController {
    private(set) var isPresentedInHost = true
    lazy var toast = ToastManager(target: DMPOverlayTarget(in: view))
    lazy var modal = ModalManager(target: DMPOverlayTarget(in: view))
    lazy var actionSheet = ActionSheetManager(target: DMPOverlayTarget(in: view))

    var currentPage: DMPPageController? {
        topViewController as? DMPPageController
            ?? (topViewController as? DMPTabBarContainerController)?.currentPageController
    }

    func mount(in container: UIView, parent: UIViewController) {
        setNavigationBarHidden(true, animated: false)
        parent.addChild(self)
        // The parent may already have completed its appearance. In that
        // case UIKit won't start a new transition for a late child stack.
        let visible = container.window != nil && parent.transitionCoordinator == nil
        if visible { beginAppearanceTransition(true, animated: false) }
        view.clipsToBounds = true
        view.frame = container.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(view)
        didMove(toParent: parent)
        if visible { endAppearanceTransition() }
    }

    func unmount() {
        guard parent != nil else { return }
        clearPresentation()
        let visible = viewIfLoaded?.window != nil && isPresentedInHost
        willMove(toParent: nil)
        if visible { beginAppearanceTransition(false, animated: false) }
        view.removeFromSuperview()
        removeFromParent()
        if visible { endAppearanceTransition() }
    }

    func clearPresentation() {
        currentPage?.dismissEmbeddedPreview()
        toast.clearEmbedded()
        modal.clearEmbedded()
        actionSheet.clearEmbedded()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        isPresentedInHost = true
        DMPAppManager.sharedInstance().embeddedVisibilityChanged(self, visible: true)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        isPresentedInHost = false
        DMPAppManager.sharedInstance().embeddedVisibilityChanged(self, visible: false)
    }
}
