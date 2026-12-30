//
//  DMPPageController.swift
//  dimina
//
//  Created by Lehem on 2025/5/15.
//

import Foundation
import SwiftUI
import UIKit
import WebKit

/// DMPPageController is a specialized view controller for displaying mini-program pages
/// It directly integrates the functionality of both DMPPage and DMPViewController
public class DMPPageController: UIViewController {

    // Weak reference to the navigator
    private(set) weak var navigator: DMPNavigator?

    // Page properties
    private let pagePath: String
    private let query: [String: Any]?
    private let appConfig: DMPAppConfig
    private weak var app: DMPApp?
    private let isRoot: Bool
    private let showsLaunchLoading: Bool

    // 这个页面为什么被拆掉。默认按路由处理：系统主动回收、宿主自己 pop 都属于路由，
    // 页面照常卸载。退出小程序由关闭方在拆栈之前标注，见 DMPNavigator.markPageTeardownReason。
    private var pageStateTeardownReason: DMPPageStateTeardown = .routing

    // WebView related
    private var webview: DMPWebview
    private let loadingStateObserverToken = UUID()
    private var hostingController: UIHostingController<DMPWebViewContainer>?
    private var customNavigationBar: UIView?
    private var customNavigationContentView: UIView?
    private var customNavigationTitleLabel: UILabel?
    private var customNavigationLoadingIndicator: UIActivityIndicatorView?
    private var customNavigationBackButton: UIButton?
    private var customNavigationHomeButton: UIButton?
    // 微信真机 home 图标带灰色圆形底，比返回箭头更粗更显眼；颜色随导航栏深浅切换，见 updateCustomHomeButton
    private var customNavigationHomeButtonBackground: UIView?
    // home 键的两套水平位置：独占左槽（栈底自动规则）/ 紧随返回箭头之后
    // （homeButton: true 的内页，微信实测两者并存），按 showBack 切换激活
    private var homeButtonLeadingToEdge: NSLayoutConstraint?
    private var homeButtonLeadingAfterBack: NSLayoutConstraint?
    private var miniProgramMenuContainerView: UIView?
    private var isClosingMiniProgram = false
    private var webViewTopToNavigationConstraint: NSLayoutConstraint?
    private var webViewTopToViewConstraint: NSLayoutConstraint?
    private var loadingView: UIView?
    private weak var loadingParentController: UIViewController?

    // State
    private var isWebViewDestroyed = false
    private var hasDispatchedPageUnload = false
    private var hasStartedLoading = false
    private var lastViewportSize: CGSize?
    private weak var embeddedPreview: UIViewController?
    private var hasShownLaunchLoading = false
    private var pageLoadFailed = false
    private var navigationStatusBarStyle: UIStatusBarStyle = .darkContent

    public override var preferredStatusBarStyle: UIStatusBarStyle {
        navigationStatusBarStyle
    }

    public override var prefersStatusBarHidden: Bool {
        let record = navigator?.pageRecord(webViewId: webview.getWebViewId())
        return !(record?.statusBarVisible ?? app?.getBundleAppConfig()?.initialStatusBarVisible ?? true)
    }

    /// Initialization method
    /// - Parameters:
    ///   - pagePath: Page path
    ///   - query: Query parameters
    ///   - appConfig: App configuration
    ///   - app: App instance
    ///   - navigator: Navigator
    ///   - isRoot: Whether this is a root view controller
    ///   - showsLaunchLoading: Whether to show the app launch loading overlay
    public init(
        pagePath: String, query: [String: Any]?, appConfig: DMPAppConfig, app: DMPApp?,
        navigator: DMPNavigator?, isRoot: Bool = false, showsLaunchLoading: Bool = false
    ) {
        self.pagePath = pagePath
        self.query = query
        self.appConfig = appConfig
        self.app = app
        self.navigator = navigator
        self.isRoot = isRoot
        self.showsLaunchLoading = showsLaunchLoading

        // Create WebView
        self.webview = (app?.render!.createWebView(appName: appConfig.appName))!

        super.init(nibName: nil, bundle: nil)

        // Configure WebView - Configure immediately to ensure page path is set correctly
        configWebView()
        observeLoadingState()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    // Configure WebView
    private func configWebView() {        
        // Set page path and query parameters
        self.webview.setPagePath(pagePath: pagePath)
        if let query = query {
            self.webview.setQuery(query: query)
        }
        
        DMPLogger.debug("🔧 DMPPageController: WebView (ID: \(webview.getWebViewId())) configuration completed, current page path: \(webview.getPagePath())")
        
        app?.render?.setupJSBridge(webViewId: webview.getWebViewId())

    }

    // View loaded
    public override func viewDidLoad() {
        super.viewDidLoad()

        view.backgroundColor = .white
        setupCustomNavigationBar()

        // Create SwiftUI view container
        let webViewContainer = DMPWebViewContainer(webview: webview, isRoot: isRoot)
        hostingController = UIHostingController(rootView: webViewContainer)

        // Add child view controller
        if let hostingController = hostingController {
            addChild(hostingController)
            view.addSubview(hostingController.view)
            hostingController.view.translatesAutoresizingMaskIntoConstraints = false
            webViewTopToNavigationConstraint = hostingController.view.topAnchor.constraint(
                equalTo: customNavigationBar?.bottomAnchor ?? view.topAnchor
            )
            webViewTopToViewConstraint = hostingController.view.topAnchor.constraint(equalTo: view.topAnchor)
            NSLayoutConstraint.activate([
                webViewTopToNavigationConstraint!,
                hostingController.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                hostingController.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                hostingController.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            ])
            hostingController.didMove(toParent: self)
        }

        // Set navigation bar style
        setupNavigationBar()
    }

    // View will appear
    public override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        NotificationCenter.default.addObserver(
            self, selector: #selector(keyboardFrameChanged(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(keyboardFrameChanged(_:)),
            name: UIResponder.keyboardWillHideNotification, object: nil
        )
        navigationController?.setNavigationBarHidden(true, animated: false)
        navigator?.setCapsuleVisible(true)
        if loadingView == nil {
            navigator?.bringCapsuleToFront()
        }
        setupNavigationBar()
        showPageLoadingIfNeeded()
    }

    @objc private func keyboardFrameChanged(_ notification: Notification) {
        guard !isWebViewDestroyed, let window = viewIfLoaded?.window, window.isKeyWindow,
              let navigator, navigator.isActiveNavigationOwner(), navigator.activePageController() === self,
              notification.userInfo?[UIResponder.keyboardIsLocalUserInfoKey] as? Bool != false
        else { return }
        let screen = window.screen
        if let keyboardScreen = notification.object as? UIScreen, keyboardScreen !== screen { return }

        let webViewId = webview.getWebViewId()
        if notification.name == UIResponder.keyboardWillHideNotification {
            app?.clearKeyboardHeight(webViewId: webViewId)
            return
        }
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let overlap = view.bounds.intersection(view.convert(frame, from: screen.coordinateSpace))
        let height = overlap.isNull ? 0 : Int(overlap.height.rounded())
        if height > 0 && containsFirstResponder(webview.getWebView()) {
            app?.notifyKeyboardHeight(height, webViewId: webViewId)
        } else {
            // The keyboard can stay visible while focus moves to the host.
            app?.clearKeyboardHeight(webViewId: webViewId)
        }
    }

    private func containsFirstResponder(_ view: UIView) -> Bool {
        view.isFirstResponder || view.subviews.contains(where: containsFirstResponder)
    }

    public override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateEmbeddedViewport()
        navigator?.updateCapsuleLayout()
        if let customNavigationBar = customNavigationBar, !customNavigationBar.isHidden {
            view.bringSubviewToFront(customNavigationBar)
        }
        if let miniProgramMenuContainerView = miniProgramMenuContainerView {
            miniProgramMenuContainerView.superview?.bringSubviewToFront(miniProgramMenuContainerView)
        }
        loadingView?.superview?.bringSubviewToFront(loadingView!)
    }

    // View did appear
    public override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        startLoadingIfNeeded()
        updateEmbeddedViewport()
    }

    /// SDK previews belong to the current page. A UIKit full-screen presentation
    /// would otherwise cover the host and any other embedded mini programs.
    func presentEmbeddedPreview(_ controller: UIViewController) -> Bool {
        guard let navigator, navigator.isEmbedded, navigator.isActiveNavigationOwner(),
              navigator.activePageController() === self, embeddedPreview == nil,
              viewIfLoaded?.window != nil, !isWebViewDestroyed else { return false }
        view.endEditing(true)
        embeddedPreview = controller
        addChild(controller)
        controller.view.frame = view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.view.clipsToBounds = true
        controller.beginAppearanceTransition(true, animated: false)
        view.addSubview(controller.view)
        controller.didMove(toParent: self)
        controller.endAppearanceTransition()
        return true
    }

    func dismissEmbeddedPreview() {
        guard let controller = embeddedPreview else { return }
        embeddedPreview = nil
        controller.willMove(toParent: nil)
        controller.beginAppearanceTransition(false, animated: false)
        controller.view.removeFromSuperview()
        controller.removeFromParent()
        controller.endAppearanceTransition()
    }

    func updateEmbeddedViewport() {
        guard let app, let navigator, navigator.isActiveNavigationOwner(),
              let card = navigator.navigationController as? DMPEmbeddedNavigationController, card.isPresentedInHost,
              navigator.activePageController() === self, !isWebViewDestroyed,
              let view = viewIfLoaded, view.window != nil, !view.bounds.isEmpty else { return }
        let bounds = view.bounds
        // A host may insert the child after its own appearance transition.
        // UIKit doesn't always forward viewDidAppear in that case.
        startLoadingIfNeeded()
        // Keep the initial measurement until domReady. A layout change while
        // scripts are loading must not disappear into a non-existent Page.
        let id = webview.getWebViewId()
        let resized = lastViewportSize.map { $0 != bounds.size } ?? false
        if resized {
            guard app.getCurrentWebViewId() == id,
                  navigator.pageRecord(webViewId: id)?.embeddedDomReady == true else { return }
        }
        lastViewportSize = bounds.size
        app.container?.updateEmbeddedViewport(webViewId: id, size: bounds.size, pageResized: resized)
    }

    private func startLoadingIfNeeded() {
        guard !hasStartedLoading, !isWebViewDestroyed else {
            return
        }

        hasStartedLoading = true
        showPageLoadingIfNeeded()
        webview.poolState = .loading
        webview.loadPageFrame(enableVConsole: appConfig.isVConsoleEnabled)
    }

    public func preparePageLoading(in parentController: UIViewController) {
        guard showsLaunchLoading else {
            return
        }

        installPageLoading(in: parentController, isVisible: false)
    }

    private func observeLoadingState() {
        webview.setLoadingStateObserver(
            ownerToken: loadingStateObserverToken,
            onFailure: { [weak self] in self?.showPageLoadFailure() }
        ) { [weak self] isLoading in
            let updateLoading = {
                if isLoading {
                    self?.showPageLoadingIfNeeded()
                } else {
                    self?.hidePageLoading()
                }
            }

            if Thread.isMainThread {
                updateLoading()
            } else {
                DispatchQueue.main.async {
                    updateLoading()
                }
            }
        }
    }

    private func showPageLoadFailure() {
        guard !isWebViewDestroyed, !pageLoadFailed else { return }
        pageLoadFailed = true
        if app?.getCurrentWebViewId() == webview.getWebViewId() {
            app?.container?.isNavigating = false
        }
        hidePageLoading()
        hostingController?.view.isHidden = true
        view.backgroundColor = .systemBackground

        // Keep module paths and JS exceptions out of the user-facing message.
        let message = UILabel()
        message.text = "页面加载失败"
        message.font = .preferredFont(forTextStyle: .body)
        message.adjustsFontForContentSizeCategory = true
        let action = UIButton(type: .system)
        action.setTitle(isRoot ? "关闭小程序" : "返回", for: .normal)
        action.accessibilityIdentifier = "dimina.pageLoadFailure.close"
        action.addTarget(self, action: #selector(dismissFailedPage), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [message, action])
        stack.accessibilityIdentifier = "dimina.pageLoadFailure"
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            action.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
    }

    @objc private func dismissFailedPage() {
        if isRoot { closeMiniProgramFromCapsule() } else { backButtonTapped() }
    }

    private func showPageLoadingIfNeeded() {
        guard showsLaunchLoading, !hasShownLaunchLoading, !pageLoadFailed else {
            return
        }

        hasShownLaunchLoading = true
        showPageLoading()
    }

    private func showPageLoading() {
        let parentController = loadingParentController ?? navigationController ?? self
        installPageLoading(in: parentController, isVisible: true)
    }

    private func installPageLoading(in parentController: UIViewController, isVisible: Bool) {
        let parentView = parentController.view!

        if let loadingView = self.loadingView {
            loadingView.superview?.bringSubviewToFront(loadingView)
            UIView.performWithoutAnimation {
                loadingView.alpha = isVisible ? 1 : 0
                loadingView.isUserInteractionEnabled = isVisible
                parentView.layoutIfNeeded()
            }
            return
        }

        let loadingView = makePageLoadingView()
        loadingView.translatesAutoresizingMaskIntoConstraints = false
        loadingView.alpha = isVisible ? 1 : 0
        loadingView.isUserInteractionEnabled = isVisible

        parentView.addSubview(loadingView)
        NSLayoutConstraint.activate([
            loadingView.topAnchor.constraint(equalTo: parentView.topAnchor),
            loadingView.bottomAnchor.constraint(equalTo: parentView.bottomAnchor),
            loadingView.leadingAnchor.constraint(equalTo: parentView.leadingAnchor),
            loadingView.trailingAnchor.constraint(equalTo: parentView.trailingAnchor),
        ])
        parentView.bringSubviewToFront(loadingView)
        UIView.performWithoutAnimation {
            parentView.layoutIfNeeded()
        }

        self.loadingView = loadingView
        self.loadingParentController = parentController
    }

    private func setupCustomNavigationBar() {
        let navigationBar = UIView()
        navigationBar.translatesAutoresizingMaskIntoConstraints = false

        let contentView = UIView()
        contentView.translatesAutoresizingMaskIntoConstraints = false

        let backButton = UIButton(type: .custom)
        backButton.translatesAutoresizingMaskIntoConstraints = false
        backButton.addTarget(self, action: #selector(customBackButtonTapped), for: .touchUpInside)

        let homeButton = UIButton(type: .custom)
        homeButton.translatesAutoresizingMaskIntoConstraints = false
        homeButton.accessibilityLabel = "Home"
        homeButton.addTarget(self, action: #selector(homeButtonTapped), for: .touchUpInside)

        let homeButtonBackground = UIView()
        homeButtonBackground.translatesAutoresizingMaskIntoConstraints = false
        homeButtonBackground.isUserInteractionEnabled = false
        homeButtonBackground.layer.cornerRadius = 16

        let titleLabel = UILabel()
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.textAlignment = .center
        titleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        titleLabel.lineBreakMode = .byTruncatingTail

        let loadingIndicator = UIActivityIndicatorView(style: .medium)
        loadingIndicator.translatesAutoresizingMaskIntoConstraints = false
        loadingIndicator.hidesWhenStopped = true
        loadingIndicator.accessibilityIdentifier = "dimina.navigation.loading"

        view.addSubview(navigationBar)
        navigationBar.addSubview(contentView)
        contentView.addSubview(backButton)
        contentView.addSubview(homeButtonBackground)
        contentView.addSubview(homeButton)
        contentView.addSubview(loadingIndicator)
        contentView.addSubview(titleLabel)

        NSLayoutConstraint.activate([
            navigationBar.topAnchor.constraint(equalTo: view.topAnchor),
            navigationBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            navigationBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            contentView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            contentView.leadingAnchor.constraint(equalTo: navigationBar.leadingAnchor),
            contentView.trailingAnchor.constraint(equalTo: navigationBar.trailingAnchor),
            contentView.bottomAnchor.constraint(equalTo: navigationBar.bottomAnchor),
            contentView.heightAnchor.constraint(equalToConstant: DMPMenuButtonLayout.navigationBarContentHeight),

            backButton.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 8),
            backButton.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            backButton.widthAnchor.constraint(equalToConstant: 44),
            backButton.heightAnchor.constraint(equalToConstant: 44),

            homeButton.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            homeButton.widthAnchor.constraint(equalToConstant: 44),
            homeButton.heightAnchor.constraint(equalToConstant: 44),

            homeButtonBackground.centerXAnchor.constraint(equalTo: homeButton.centerXAnchor),
            homeButtonBackground.centerYAnchor.constraint(equalTo: homeButton.centerYAnchor),
            homeButtonBackground.widthAnchor.constraint(equalToConstant: 32),
            homeButtonBackground.heightAnchor.constraint(equalToConstant: 32),

            loadingIndicator.centerYAnchor.constraint(equalTo: titleLabel.centerYAnchor),
            loadingIndicator.trailingAnchor.constraint(equalTo: titleLabel.leadingAnchor, constant: -6),

            titleLabel.centerXAnchor.constraint(equalTo: contentView.centerXAnchor),
            titleLabel.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            titleLabel.leadingAnchor.constraint(greaterThanOrEqualTo: backButton.trailingAnchor, constant: 8),
            titleLabel.trailingAnchor.constraint(
                lessThanOrEqualTo: contentView.trailingAnchor,
                constant: -DMPMenuButtonLayout.titleTrailingInset
            )
        ])

        let homeLeadingToEdge = homeButton.leadingAnchor.constraint(
            equalTo: contentView.leadingAnchor, constant: 8)
        // 44pt 触摸热区本身比图标大（图标 24pt 居中，热区两侧各留 10pt），
        // 热区自带的留白已经提供了视觉间距，这里不再叠加额外 margin，
        // 否则视觉间距会远超微信原生 `.navigator-hd a+a{margin-left:10px}` 的 10pt
        let homeLeadingAfterBack = homeButton.leadingAnchor.constraint(
            equalTo: backButton.trailingAnchor)
        homeLeadingToEdge.isActive = true
        homeButtonLeadingToEdge = homeLeadingToEdge
        homeButtonLeadingAfterBack = homeLeadingAfterBack

        customNavigationBar = navigationBar
        customNavigationContentView = contentView
        customNavigationBackButton = backButton
        customNavigationHomeButton = homeButton
        customNavigationHomeButtonBackground = homeButtonBackground
        customNavigationTitleLabel = titleLabel
        customNavigationLoadingIndicator = loadingIndicator
    }

    private func makePageLoadingView() -> UIView {
        let container = UIView()
        container.accessibilityIdentifier = "dimina.launchLoading"
        container.backgroundColor = .white

        let stackView = UIStackView()
        stackView.axis = .vertical
        stackView.alignment = .center
        stackView.spacing = 8
        stackView.translatesAutoresizingMaskIntoConstraints = false

        let iconView = UIView()
        iconView.translatesAutoresizingMaskIntoConstraints = false

        let ringView = UIView()
        ringView.layer.borderColor = UIColor.gray.withAlphaComponent(0.3).cgColor
        ringView.layer.borderWidth = 1
        ringView.layer.cornerRadius = 30
        ringView.translatesAutoresizingMaskIntoConstraints = false

        let appIconView = UIView()
        appIconView.backgroundColor = loadingIconColor(for: webview.appName)
        appIconView.layer.cornerRadius = 20
        appIconView.translatesAutoresizingMaskIntoConstraints = false

        let rotorView = UIView()
        rotorView.translatesAutoresizingMaskIntoConstraints = false

        let dotView = UIView()
        dotView.backgroundColor = .systemGreen
        dotView.layer.cornerRadius = 3
        dotView.translatesAutoresizingMaskIntoConstraints = false

        let initialLabel = UILabel()
        initialLabel.text = String(webview.appName.prefix(1))
        initialLabel.textColor = .white
        initialLabel.font = .systemFont(ofSize: 16, weight: .bold)
        initialLabel.textAlignment = .center
        initialLabel.translatesAutoresizingMaskIntoConstraints = false

        let appNameLabel = UILabel()
        appNameLabel.text = webview.appName
        appNameLabel.textColor = .label
        appNameLabel.font = .systemFont(ofSize: 14, weight: .medium)
        appNameLabel.textAlignment = .center

        container.addSubview(stackView)
        stackView.addArrangedSubview(iconView)
        stackView.addArrangedSubview(appNameLabel)

        iconView.addSubview(ringView)
        iconView.addSubview(appIconView)
        iconView.addSubview(rotorView)
        rotorView.addSubview(dotView)
        appIconView.addSubview(initialLabel)

        NSLayoutConstraint.activate([
            stackView.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            stackView.centerYAnchor.constraint(equalTo: container.centerYAnchor),

            iconView.widthAnchor.constraint(equalToConstant: 60),
            iconView.heightAnchor.constraint(equalToConstant: 60),

            ringView.centerXAnchor.constraint(equalTo: iconView.centerXAnchor),
            ringView.centerYAnchor.constraint(equalTo: iconView.centerYAnchor),
            ringView.widthAnchor.constraint(equalToConstant: 60),
            ringView.heightAnchor.constraint(equalToConstant: 60),

            appIconView.centerXAnchor.constraint(equalTo: iconView.centerXAnchor),
            appIconView.centerYAnchor.constraint(equalTo: iconView.centerYAnchor),
            appIconView.widthAnchor.constraint(equalToConstant: 40),
            appIconView.heightAnchor.constraint(equalToConstant: 40),

            rotorView.centerXAnchor.constraint(equalTo: iconView.centerXAnchor),
            rotorView.centerYAnchor.constraint(equalTo: iconView.centerYAnchor),
            rotorView.widthAnchor.constraint(equalToConstant: 60),
            rotorView.heightAnchor.constraint(equalToConstant: 60),

            dotView.centerXAnchor.constraint(equalTo: rotorView.centerXAnchor),
            dotView.centerYAnchor.constraint(equalTo: rotorView.topAnchor),
            dotView.widthAnchor.constraint(equalToConstant: 6),
            dotView.heightAnchor.constraint(equalToConstant: 6),

            initialLabel.centerXAnchor.constraint(equalTo: appIconView.centerXAnchor),
            initialLabel.centerYAnchor.constraint(equalTo: appIconView.centerYAnchor),
        ])

        let rotation = CABasicAnimation(keyPath: "transform.rotation.z")
        rotation.fromValue = 0
        rotation.toValue = Double.pi * 2
        rotation.duration = 1.2
        rotation.repeatCount = .infinity
        rotation.timingFunction = CAMediaTimingFunction(name: .linear)
        rotorView.layer.add(rotation, forKey: "loading.rotation")

        return container
    }

    private func loadingIconColor(for name: String) -> UIColor {
        guard !name.isEmpty else {
            return UIColor(red: 33 / 255, green: 150 / 255, blue: 243 / 255, alpha: 1)
        }

        var hash: Int32 = 0
        for scalar in name.unicodeScalars {
            hash = 31 &* hash &+ Int32(scalar.value)
        }

        let hue = CGFloat(abs(hash % 360)) / 360.0
        let saturation = CGFloat(0.7 + Float(hash % 3000) / 10000.0)
        let brightness = CGFloat(0.8 + Float(hash % 2000) / 10000.0)
        return UIColor(hue: hue, saturation: saturation, brightness: brightness, alpha: 1)
    }

    private func hidePageLoading() {
        guard let loadingView = loadingView else {
            return
        }

        loadingView.removeFromSuperview()

        self.loadingView = nil
        self.loadingParentController = nil

        setupNavigationBar()
        navigator?.bringCapsuleToFront()
    }

    public func updateNavigationTitle(_ title: String) {
        let nextTitle = title.isEmpty ? appConfig.appName : title
        customNavigationTitleLabel?.text = nextTitle
        navigationItem.title = nextTitle
    }

    public func updateNavigationColor(backgroundColor: UIColor, textColor: UIColor, darkStyle: Bool) {
        navigationStatusBarStyle = darkStyle ? .lightContent : .darkContent
        setNeedsStatusBarAppearanceUpdate()
        customNavigationBar?.backgroundColor = backgroundColor
        customNavigationTitleLabel?.textColor = textColor
        customNavigationLoadingIndicator?.color = textColor
        updateCustomBackButton(darkStyle: darkStyle)
        updateCustomHomeButton(darkStyle: darkStyle)
        if let navigator, !navigator.isEmbedded, navigator.isActiveNavigationOwner(),
           let top = navigator.navigationController?.topViewController,
           top === self || (top as? DMPTabBarContainerController)?.currentPageController === self {
            navigator.updateCapsuleAppearance(whiteForeground: darkStyle)
            navigator.navigationController?.navigationBar.barStyle = darkStyle ? .black : .default
            navigator.navigationController?.setNeedsStatusBarAppearanceUpdate()
            DMPUIManager.updateWindowStyle(isDarkTheme: darkStyle)
        }
    }

    public func updateNavigationBarLoading(_ loading: Bool) {
        if loading {
            customNavigationLoadingIndicator?.startAnimating()
        } else {
            customNavigationLoadingIndicator?.stopAnimating()
        }
    }

    private func updateCustomBackButton(darkStyle: Bool) {
        guard let backButton = customNavigationBackButton else {
            return
        }

        if let bundle = DMPResourceManager.assetsBundle {
            let imageName = darkStyle ? "arrow-back-dark" : "arrow-back-light"
            if let image = UIImage(named: imageName, in: bundle, compatibleWith: nil) {
                backButton.setImage(image.withRenderingMode(.alwaysOriginal), for: .normal)
                backButton.setTitle(nil, for: .normal)
                return
            }
        }

        backButton.setImage(nil, for: .normal)
        backButton.setTitle("back", for: .normal)
        backButton.setTitleColor(darkStyle ? .white : .black, for: .normal)
    }

    private func updateCustomHomeButton(darkStyle: Bool) {
        guard let homeButton = customNavigationHomeButton else {
            return
        }

        // 微信真机 home 图标的灰色圆形底，颜色随导航栏深浅切换
        customNavigationHomeButtonBackground?.backgroundColor = darkStyle
            ? UIColor.white.withAlphaComponent(0.24)
            : UIColor(red: 0.839, green: 0.839, blue: 0.839, alpha: 1)

        // 与返回箭头同机制：按 darkStyle 选择 Material home 造型的 SVG 资产
        if let bundle = DMPResourceManager.assetsBundle {
            let imageName = darkStyle ? "home-dark" : "home-light"
            if let image = UIImage(named: imageName, in: bundle, compatibleWith: nil) {
                homeButton.setImage(image.withRenderingMode(.alwaysOriginal), for: .normal)
                return
            }
        }

        // 资产缺失时退回 SF Symbol 模板渲染
        if let homeImage = UIImage(systemName: "house") {
            homeButton.setImage(homeImage.withRenderingMode(.alwaysTemplate), for: .normal)
        }
        homeButton.tintColor = darkStyle ? .white : .black
    }

    @objc private func customBackButtonTapped() {
        backButtonTapped()
    }

    // 路由判定收敛在 DMPNavigator.navigateHome（switchTab / redirectTo 的选择），按钮只发起
    @objc private func homeButtonTapped() {
        Task { @MainActor [weak self] in
            await self?.navigator?.navigateHome()
        }
    }

    func showMiniProgramMenuFromCapsule() {
        showMiniProgramMenu()
    }

    func closeMiniProgramFromCapsule() {
        guard !isClosingMiniProgram else {
            return
        }
        isClosingMiniProgram = true

        dismissMiniProgramMenu()
        navigator?.setCapsuleEnabled(false)

        guard let app else {
            isClosingMiniProgram = false
            navigator?.setCapsuleEnabled(true)
            return
        }
        // A failed entry has no running page to resume on the next launch.
        let discardFailedEntry = isRoot && pageLoadFailed
        Task { @MainActor [weak self] in
            do {
                if discardFailedEntry {
                    try await app.closeMiniProgram()
                } else {
                    try await app.hideMiniProgram()
                }
                self?.isClosingMiniProgram = false
            } catch {
                self?.isClosingMiniProgram = false
                self?.navigator?.setCapsuleEnabled(true)
                DMPLogger.debug("capsule close rejected: \(error.localizedDescription)")
            }
        }
    }

    private func showMiniProgramMenu() {
        guard miniProgramMenuContainerView == nil else {
            return
        }

        let overlay = UIControl()
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        overlay.addTarget(self, action: #selector(dismissMiniProgramMenu), for: .touchUpInside)

        let sheetView = UIView()
        sheetView.translatesAutoresizingMaskIntoConstraints = false
        sheetView.backgroundColor = .white
        sheetView.layer.cornerRadius = 18
        if #available(iOS 11.0, *) {
            sheetView.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        }

        let iconLabel = UILabel()
        iconLabel.translatesAutoresizingMaskIntoConstraints = false
        iconLabel.text = String(appConfig.appName.prefix(1)).isEmpty ? "小" : String(appConfig.appName.prefix(1))
        iconLabel.textAlignment = .center
        iconLabel.font = .systemFont(ofSize: 18, weight: .medium)
        iconLabel.textColor = UIColor(red: 138 / 255, green: 138 / 255, blue: 138 / 255, alpha: 1)
        iconLabel.backgroundColor = UIColor(red: 244 / 255, green: 244 / 255, blue: 244 / 255, alpha: 1)
        iconLabel.layer.cornerRadius = 22
        iconLabel.clipsToBounds = true

        let titleLabel = UILabel()
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = appConfig.appName
        titleLabel.font = .systemFont(ofSize: 18, weight: .semibold)
        titleLabel.textColor = UIColor(red: 32 / 255, green: 32 / 255, blue: 32 / 255, alpha: 1)

        let subtitleLabel = UILabel()
        subtitleLabel.translatesAutoresizingMaskIntoConstraints = false
        subtitleLabel.text = "小程序"
        subtitleLabel.font = .systemFont(ofSize: 14)
        subtitleLabel.textColor = UIColor(red: 154 / 255, green: 154 / 255, blue: 154 / 255, alpha: 1)

        let titleStack = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel])
        titleStack.translatesAutoresizingMaskIntoConstraints = false
        titleStack.axis = .vertical
        titleStack.spacing = 3

        let headerView = UIView()
        headerView.translatesAutoresizingMaskIntoConstraints = false
        headerView.addSubview(iconLabel)
        headerView.addSubview(titleStack)

        let topDivider = UIView()
        topDivider.translatesAutoresizingMaskIntoConstraints = false
        topDivider.backgroundColor = UIColor(red: 242 / 255, green: 242 / 255, blue: 242 / 255, alpha: 1)

        let iconColor = UIColor(red: 51 / 255, green: 51 / 255, blue: 51 / 255, alpha: 1)
        let symbolConfiguration = UIImage.SymbolConfiguration(pointSize: 24, weight: .medium)

        let reenterItem = makeMiniProgramMenuItem(
            title: "重新进入\n小程序",
            image: UIImage(systemName: "arrow.clockwise", withConfiguration: symbolConfiguration)?
                .withTintColor(iconColor, renderingMode: .alwaysOriginal) ?? UIImage(),
            action: #selector(miniProgramMenuReenterTapped)
        )
        let closeItem = makeMiniProgramMenuItem(
            title: "关闭小程序",
            image: UIImage(systemName: "xmark", withConfiguration: symbolConfiguration)?
                .withTintColor(iconColor, renderingMode: .alwaysOriginal) ?? UIImage(),
            action: #selector(miniProgramMenuCloseTapped)
        )

        let actionStack = UIStackView(arrangedSubviews: [reenterItem, closeItem])
        actionStack.translatesAutoresizingMaskIntoConstraints = false
        actionStack.axis = .horizontal
        actionStack.distribution = .fill
        actionStack.spacing = 16

        let bottomDivider = UIView()
        bottomDivider.translatesAutoresizingMaskIntoConstraints = false
        bottomDivider.backgroundColor = UIColor(red: 237 / 255, green: 237 / 255, blue: 237 / 255, alpha: 1)

        let cancelButton = UIButton(type: .custom)
        cancelButton.translatesAutoresizingMaskIntoConstraints = false
        cancelButton.setTitle("取消", for: .normal)
        cancelButton.setTitleColor(UIColor(red: 87 / 255, green: 107 / 255, blue: 149 / 255, alpha: 1), for: .normal)
        cancelButton.titleLabel?.font = .systemFont(ofSize: 18)
        cancelButton.addTarget(self, action: #selector(dismissMiniProgramMenu), for: .touchUpInside)

        guard let presentationView = navigationController?.view ?? parent?.view ?? view else {
            return
        }
        presentationView.addSubview(overlay)
        overlay.addSubview(sheetView)
        sheetView.addSubview(headerView)
        sheetView.addSubview(topDivider)
        sheetView.addSubview(actionStack)
        sheetView.addSubview(bottomDivider)
        sheetView.addSubview(cancelButton)

        let bottomInset = presentationView.safeAreaInsets.bottom
        NSLayoutConstraint.activate([
            overlay.topAnchor.constraint(equalTo: presentationView.topAnchor),
            overlay.leadingAnchor.constraint(equalTo: presentationView.leadingAnchor),
            overlay.trailingAnchor.constraint(equalTo: presentationView.trailingAnchor),
            overlay.bottomAnchor.constraint(equalTo: presentationView.bottomAnchor),

            sheetView.leadingAnchor.constraint(equalTo: overlay.leadingAnchor),
            sheetView.trailingAnchor.constraint(equalTo: overlay.trailingAnchor),
            sheetView.bottomAnchor.constraint(equalTo: overlay.bottomAnchor),

            headerView.topAnchor.constraint(equalTo: sheetView.topAnchor),
            headerView.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor),
            headerView.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor),
            headerView.heightAnchor.constraint(equalToConstant: 84),

            iconLabel.leadingAnchor.constraint(equalTo: headerView.leadingAnchor, constant: 24),
            iconLabel.centerYAnchor.constraint(equalTo: headerView.centerYAnchor),
            iconLabel.widthAnchor.constraint(equalToConstant: 44),
            iconLabel.heightAnchor.constraint(equalToConstant: 44),

            titleStack.leadingAnchor.constraint(equalTo: iconLabel.trailingAnchor, constant: 14),
            titleStack.centerYAnchor.constraint(equalTo: headerView.centerYAnchor),
            titleStack.trailingAnchor.constraint(lessThanOrEqualTo: headerView.trailingAnchor, constant: -24),

            topDivider.topAnchor.constraint(equalTo: headerView.bottomAnchor),
            topDivider.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor),
            topDivider.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor),
            topDivider.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),

            actionStack.topAnchor.constraint(equalTo: topDivider.bottomAnchor, constant: 20),
            actionStack.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor, constant: 24),
            actionStack.widthAnchor.constraint(equalToConstant: 172),
            actionStack.heightAnchor.constraint(equalToConstant: 94),

            bottomDivider.topAnchor.constraint(equalTo: actionStack.bottomAnchor, constant: 20),
            bottomDivider.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor),
            bottomDivider.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor),
            bottomDivider.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),

            cancelButton.topAnchor.constraint(equalTo: bottomDivider.bottomAnchor),
            cancelButton.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor),
            cancelButton.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor),
            cancelButton.heightAnchor.constraint(equalToConstant: 58),
            cancelButton.bottomAnchor.constraint(equalTo: sheetView.bottomAnchor, constant: -bottomInset),
        ])

        miniProgramMenuContainerView = overlay
        presentationView.bringSubviewToFront(overlay)
    }

    private func makeMiniProgramMenuItem(title: String, image: UIImage, action: Selector) -> UIControl {
        let control = UIControl()
        control.translatesAutoresizingMaskIntoConstraints = false
        control.addTarget(self, action: action, for: .touchUpInside)

        let iconContainer = UIView()
        iconContainer.translatesAutoresizingMaskIntoConstraints = false
        iconContainer.backgroundColor = UIColor(red: 248 / 255, green: 248 / 255, blue: 248 / 255, alpha: 1)
        iconContainer.layer.cornerRadius = 10
        iconContainer.isUserInteractionEnabled = false

        let imageView = UIImageView(image: image)
        imageView.translatesAutoresizingMaskIntoConstraints = false
        imageView.contentMode = .center

        let label = UILabel()
        label.translatesAutoresizingMaskIntoConstraints = false
        label.text = title
        label.font = .systemFont(ofSize: 13)
        label.textColor = UIColor(red: 104 / 255, green: 104 / 255, blue: 104 / 255, alpha: 1)
        label.textAlignment = .center
        label.numberOfLines = 2

        control.addSubview(iconContainer)
        iconContainer.addSubview(imageView)
        control.addSubview(label)

        NSLayoutConstraint.activate([
            control.widthAnchor.constraint(equalToConstant: 78),

            iconContainer.topAnchor.constraint(equalTo: control.topAnchor),
            iconContainer.centerXAnchor.constraint(equalTo: control.centerXAnchor),
            iconContainer.widthAnchor.constraint(equalToConstant: 52),
            iconContainer.heightAnchor.constraint(equalToConstant: 52),

            imageView.centerXAnchor.constraint(equalTo: iconContainer.centerXAnchor),
            imageView.centerYAnchor.constraint(equalTo: iconContainer.centerYAnchor),
            imageView.widthAnchor.constraint(equalToConstant: 24),
            imageView.heightAnchor.constraint(equalToConstant: 24),

            label.topAnchor.constraint(equalTo: iconContainer.bottomAnchor, constant: 8),
            label.leadingAnchor.constraint(equalTo: control.leadingAnchor),
            label.trailingAnchor.constraint(equalTo: control.trailingAnchor),
            label.bottomAnchor.constraint(lessThanOrEqualTo: control.bottomAnchor),
        ])

        return control
    }

    @objc private func dismissMiniProgramMenu() {
        miniProgramMenuContainerView?.removeFromSuperview()
        miniProgramMenuContainerView = nil
    }

    @objc private func miniProgramMenuReenterTapped() {
        dismissMiniProgramMenu()
        Task { @MainActor in
            await app?.reEnter()
        }
    }

    @objc private func miniProgramMenuCloseTapped() {
        dismissMiniProgramMenu()
        closeMiniProgramFromCapsule()
    }

    // Set navigation bar style
    private func setupNavigationBar() {
        navigationController?.setNavigationBarHidden(true, animated: false)
        navigationItem.hidesBackButton = true
        navigationItem.backButtonTitle = ""

        let pageRecord = navigator?.pageRecord(webViewId: webview.getWebViewId())
        let navStyle = pageRecord?.navStyle
            ?? app?.getBundleAppConfig()?.getPageConfig(pagePath: pagePath)
        let darkStyle = (navStyle?["navigationBarTextStyle"] as? String) == "white"
        var title = appConfig.appName
        var backgroundColor = UIColor.white
        var textColor = darkStyle ? UIColor.white : UIColor.black
        var isCustomNavigationStyle = false

        if let navStyle = navStyle {
            if let navTitle = navStyle["navigationBarTitleText"] as? String, !navTitle.isEmpty {
                title = navTitle
            }

            if let navigationStyle = navStyle["navigationStyle"] as? String {
                isCustomNavigationStyle = navigationStyle == "custom"
            }

            if let navBackgroundColor = navStyle["navigationBarBackgroundColor"] as? String {
                backgroundColor = DMPUtil.colorFromHexString(navBackgroundColor) ?? .white
            }

            if let navTextStyle = navStyle["navigationBarTextStyle"] as? String {
                textColor = navTextStyle == "white" ? .white : .black
            }

            // Only set default style if navigationItem has not been customized
            // This ensures that styles set via API are not overridden
            if navigationItem.standardAppearance == nil,
                let backgroundColor = navStyle["navigationBarBackgroundColor"] as? String,
                let textStyle = navStyle["navigationBarTextStyle"] as? String
            {

                let darkStyle = textStyle == "white"
                let bgColor = DMPUtil.colorFromHexString(backgroundColor) ?? .white
                let textColor: UIColor = darkStyle ? .white : .black

                let appearance = UINavigationBarAppearance()
                appearance.configureWithOpaqueBackground()
                appearance.backgroundColor = bgColor
                appearance.titleTextAttributes = [.foregroundColor: textColor]

                // Set navigation bar appearance for the current controller
                navigationItem.standardAppearance = appearance
                navigationItem.scrollEdgeAppearance = appearance
                navigationItem.compactAppearance = appearance

                if #available(iOS 15.0, *) {
                    navigationItem.compactScrollEdgeAppearance = appearance
                }

                // Set navigation bar button color
                navigationController?.navigationBar.tintColor = textColor

            }
        }

        if navigator?.isEmbedded == true { isCustomNavigationStyle = true }
        updateNavigationTitle(title)
        updateNavigationColor(backgroundColor: backgroundColor, textColor: textColor, darkStyle: darkStyle)
        updateNavigationBarLoading(pageRecord?.navigationBarLoading ?? false)

        let leftNav = resolveLeftNavAffordances(
            isCustomNavigationStyle: isCustomNavigationStyle,
            homeButtonForceHidden: pageRecord?.homeButtonForceHidden ?? false,
            homeButtonForcedByConfig: (navStyle?["homeButton"] as? Bool) == true
        )
        customNavigationBackButton?.isHidden = !leftNav.showBack
        customNavigationHomeButton?.isHidden = !leftNav.showHome
        customNavigationHomeButtonBackground?.isHidden = !leftNav.showHome
        // home 键位置随返回箭头存在与否切换：并存时紧随箭头，否则独占左槽
        if leftNav.showBack {
            homeButtonLeadingToEdge?.isActive = false
            homeButtonLeadingAfterBack?.isActive = true
        } else {
            homeButtonLeadingAfterBack?.isActive = false
            homeButtonLeadingToEdge?.isActive = true
        }

        customNavigationBar?.isHidden = isCustomNavigationStyle
        webViewTopToNavigationConstraint?.isActive = !isCustomNavigationStyle
        webViewTopToViewConstraint?.isActive = isCustomNavigationStyle

        if !isCustomNavigationStyle, let customNavigationBar = customNavigationBar {
            view.bringSubviewToFront(customNavigationBar)
        }
    }

    /// 导航栏左侧的两个 affordance（微信真机实测语义）：
    /// 返回箭头 = 非栈底页面或宿主隐藏胶囊；home 键 = 非首页 + 非 tabBar 页（这两条排除
    /// `homeButton: true` 也不能突破）且（栈底自动显示 ‖ 页面配置
    /// `homeButton: true`——此时与返回箭头并存）。`wx.hideHomeButton()` 只压制
    /// home 键。
    private func resolveLeftNavAffordances(
        isCustomNavigationStyle: Bool,
        homeButtonForceHidden: Bool,
        homeButtonForcedByConfig: Bool
    ) -> (showBack: Bool, showHome: Bool) {
        guard !isCustomNavigationStyle else {
            return (false, false)
        }

        // isRoot 表示这个页面在栈底（没有可以返回的上一页）
        let showBack = !isRoot || !DMPAppManager.sharedInstance().showCapsule

        if homeButtonForceHidden {
            return (showBack, false)
        }

        guard let bundleAppConfig = app?.getBundleAppConfig() else {
            return (showBack, false)
        }

        if bundleAppConfig.isTabBarPage(pagePath: pagePath) {
            return (showBack, false)
        }

        // entryPagePath 由 DMPBundleAppConfig 统一输出规范形态（无前导斜杠），
        // 只需归一化当前页一侧。pagePath 不保证已归一化：站内路由 URL
        // （navigateTo/redirectTo/switchTab/reLaunch）经 DMPUtil.queryPath 已
        // 归一化，但 tabBar 页的 pagePath 直接取自 tabBar 配置项
        // （DMPTabBarContainerController 的 onSelect/prepareInitialTab），
        // 未经 queryPath，写法不受调用方控制；entry 未知（空）时自动规则关闭
        let entryPagePath = bundleAppConfig.entryPagePath
        if entryPagePath.isEmpty || DMPUtil.normalizePagePath(pagePath) == entryPagePath {
            return (showBack, false)
        }

        return (showBack, isRoot || homeButtonForcedByConfig)
    }

    /// 仅当这个 controller 当前显示的正是 `webViewId` 时才重新计算导航栏（含
    /// home 按钮显隐）；其它页面这里不做任何事——它们的 `viewWillAppear` 会
    /// 重新跑一次 `setupNavigationBar()`，自然会读到后台期间被设置的页面标记
    public func refreshNavigationBar(ifDisplaying webViewId: Int) {
        guard webview.getWebViewId() == webViewId else { return }
        setupNavigationBar()
    }

    // Back button tap event
    @objc private func backButtonTapped() {
        let performBack = { [weak self] in
            guard let self = self else { return }
            if self.isRoot && !DMPAppManager.sharedInstance().showCapsule {
                self.closeMiniProgramFromCapsule()
                return
            }
            if let navigator = self.navigator {
                navigator.handleBackButtonTapped()
            } else {
                self.navigationController?.popViewController(animated: true)
            }
        }
        if let record = navigator?.pageRecord(webViewId: webview.getWebViewId()),
           let alertMessage = record.alertBeforeUnloadMessage,
           !alertMessage.isEmpty
        {
            let embedded = navigationController as? DMPEmbeddedNavigationController
            (embedded?.modal ?? ModalManager.shared).showModal(
                title: "",
                content: alertMessage,
                showCancel: true,
                cancelText: "取消",
                confirmText: "确定"
            ) { confirmed in
                if confirmed {
                    record.alertBeforeUnloadMessage = nil
                    performBack()
                }
            }
            return
        }
        performBack()
    }

    // Get WebView instance
    public func getWebView() -> DMPWebview {
        return webview
    }

    // Called when page is shown
    public func onShow() {
        // Add your logic here
    }
    
    // MARK: - Lifecycle Methods

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        dismissEmbeddedPreview()
        NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardWillHideNotification, object: nil)
        app?.clearKeyboardHeight(webViewId: webview.getWebViewId())
    }
    
    public override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        hidePageLoading()
        
        // Notify lifecycle management when page completely disappears
        if isMovingFromParent && navigator?.isRetainedInBackground != true {
            // Page is removed from navigation stack
            destroyWebView()
        }
    }
    
    // Destroy WebView
    private func destroyWebView() {
        // Add state check to prevent duplicate destruction
        guard !isWebViewDestroyed else {
            DMPLogger.debug("🟡 DMPPageController: WebView (ID: \(webview.getWebViewId())) has already been destroyed, skipping duplicate operation")
            return
        }
        
        DMPLogger.debug("🗑️ DMPPageController: Destroy WebView (ID: \(webview.getWebViewId()))")
        isWebViewDestroyed = true
        webview.clearLoadingStateObserver(ownerToken: loadingStateObserverToken)

        notifyRoutingUnloadIfNeeded()
        
        // Release WebView back to pool
        app?.render?.releaseWebView(webview)
    }
    
    /// 标注这次拆栈的原因。必须在页面离开导航栈之前调用：销毁可能要等转场动画结束才发生，
    /// 那时导航栈里已经找不到这个控制器了。
    public func markTeardownReason(_ reason: DMPPageStateTeardown) {
        pageStateTeardownReason = reason
    }

    /// 路由层在修改原生导航栈之前调用，保证旧页 onUnload 先于新页 onShow；真正的桥消息仍由
    /// 页面控制器单点拥有。稍后的 viewDidDisappear/deinit 会再次走这里，但不会重复派发。
    func notifyRoutingUnloadIfNeeded() {
        guard pageStateTeardownReason == .routing,
              !hasDispatchedPageUnload,
              let app
        else {
            return
        }
        hasDispatchedPageUnload = true
        let webViewId = webview.getWebViewId()
        LocationAPI.cancelPicker(owner: app.getAppIndex(), page: webViewId)
        let eventChannelId = navigator?.pageRecord(webViewId: webViewId)?.eventChannelId
        DMPPageLifecycle(app: app).onUnload(webviewId: webViewId, eventChannelId: eventChannelId)
    }

    // Manual destroy method (for external calls)
    public func destroy() {
        destroyWebView()
    }
    
    deinit {
        DMPLogger.debug("🗑️ DMPPageController: deinit (WebView ID: \(webview.getWebViewId()))")
        webview.clearLoadingStateObserver(ownerToken: loadingStateObserverToken)
        // Ensure WebView is correctly released
        destroyWebView()
    }
}

// SwiftUI view container for displaying WebView
public struct DMPWebViewContainer: View {
    @ObservedObject var webview: DMPWebview
    var isRoot: Bool = false

    public init(webview: DMPWebview, isRoot: Bool = false) {
        self.webview = webview
        self.isRoot = isRoot
    }

    public var body: some View {
        ZStack {
            DMPWebview.WebViewRepresentable(webview: webview)
        }
        .ignoresSafeArea(.container, edges: [.top, .bottom])
    }
}
