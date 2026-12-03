//
//  ModalManager.swift
//  dimina
//
//  Created by DosLin on 2025/5/10.
//

import UIKit

/// Completion handler for modal actions
public typealias ModalCompletionHandler = (Bool) -> Void

/// Completion handler for editable modal actions (`confirmed`, optional `content` text)
public typealias EditableModalCompletionHandler = (Bool, String?) -> Void

/// ModalManager is a singleton class that handles showing and hiding modal dialogs
public class ModalManager {
    
    // MARK: - Singleton
    
    /// Shared instance
    public static let shared = ModalManager()
    
    // MARK: - Properties
    
    /// Dedicated window for modals
    private var modalWindow: UIWindow?
    
    /// Modal container view
    private var containerView: UIView?

    /// Active text field when `editable == true`
    private var editableTextField: UITextField?

    /// Single-shot completion handler for the active modal
    private var currentCompletion: EditableModalCompletionHandler?
    
    /// Private initializer to enforce singleton pattern
    private init() {}
    
    // MARK: - Public Methods
    
    /// Show a modal dialog with the specified parameters
    public func showModal(
        title: String,
        content: String,
        showCancel: Bool = true,
        cancelText: String = "取消",
        cancelColor: String = "#000000",
        confirmText: String = "确定",
        confirmColor: String = "#576B95",
        completion: @escaping ModalCompletionHandler
    ) {
        showModal(
            title: title,
            content: content,
            showCancel: showCancel,
            cancelText: cancelText,
            cancelColor: cancelColor,
            confirmText: confirmText,
            confirmColor: confirmColor,
            editable: false,
            placeholderText: ""
        ) { confirmed, _ in
            completion(confirmed)
        }
    }

    /// Show a modal dialog supporting WeChat's `editable` & `placeholderText` options
    public func showModal(
        title: String,
        content: String,
        showCancel: Bool = true,
        cancelText: String = "取消",
        cancelColor: String = "#000000",
        confirmText: String = "确定",
        confirmColor: String = "#576B95",
        editable: Bool,
        placeholderText: String = "",
        completion: @escaping EditableModalCompletionHandler
    ) {
        // Ensure UI updates happen on the main thread
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            
            // Create a dedicated window for the modal
            self.createModalWindow()
            
            // Create modal content
            self.createModalContent(
                title: title,
                content: content,
                showCancel: showCancel,
                cancelText: cancelText,
                cancelColor: cancelColor,
                confirmText: confirmText,
                confirmColor: confirmColor,
                editable: editable,
                placeholderText: placeholderText,
                completion: completion
            )
            
            // Make the window visible
            self.modalWindow?.isHidden = false
            
            // Animate in
            UIView.animate(withDuration: 0.3) {
                self.modalWindow?.alpha = 1
                self.containerView?.transform = .identity
            }
        }
    }
    
    /// Hide the currently displayed modal
    private func hideModal(confirmed: Bool) {
        guard let completion = self.currentCompletion else { return }
        self.currentCompletion = nil
        let editedText = self.editableTextField?.text
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            
            // Animate out and remove modal window
            UIView.animate(withDuration: 0.2, animations: {
                self.modalWindow?.alpha = 0
                self.containerView?.transform = CGAffineTransform(scaleX: 0.9, y: 0.9)
            }) { _ in
                self.modalWindow?.isHidden = true
                self.modalWindow = nil
                self.containerView = nil
                self.editableTextField = nil
                
                // Call completion handler
                completion(confirmed, confirmed ? editedText : nil)
            }
        }
    }
    
    // MARK: - Private Methods
    
    /// Create a dedicated window for the modal
    private func createModalWindow() {
        // Create a new window
        if #available(iOS 13.0, *) {
            if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
                let window = UIWindow(windowScene: windowScene)
                window.windowLevel = .alert + 1 // Above alerts
                window.backgroundColor = UIColor.black.withAlphaComponent(0.4) // Semi-transparent background
                self.modalWindow = window
            }
        } else {
            let window = UIWindow(frame: UIScreen.main.bounds)
            window.windowLevel = .alert + 1 // Above alerts
            window.backgroundColor = UIColor.black.withAlphaComponent(0.4) // Semi-transparent background
            self.modalWindow = window
        }
        
        // Set up the root view controller (required for window)
        let viewController = UIViewController()
        viewController.view.backgroundColor = .clear
        self.modalWindow?.rootViewController = viewController
        self.modalWindow?.alpha = 0
    }
    
    /// Create the modal content
    private func createModalContent(
        title: String,
        content: String,
        showCancel: Bool,
        cancelText: String,
        cancelColor: String,
        confirmText: String,
        confirmColor: String,
        editable: Bool,
        placeholderText: String,
        completion: @escaping EditableModalCompletionHandler
    ) {
        guard let window = self.modalWindow, let rootView = window.rootViewController?.view else { return }
        self.currentCompletion = completion
        self.editableTextField = nil
        let dividerThickness: CGFloat = 0.5
        let dividerColor = UIColor.black.withAlphaComponent(0.1)
        let paragraphStyle = NSMutableParagraphStyle()
        paragraphStyle.alignment = .center
        paragraphStyle.minimumLineHeight = 17 * 1.4
        paragraphStyle.maximumLineHeight = 17 * 1.4
        
        // Create modal container
        let container = UIView()
        container.backgroundColor = .white
        container.layer.cornerRadius = 12
        container.clipsToBounds = true
        container.translatesAutoresizingMaskIntoConstraints = false
        rootView.addSubview(container)
        self.containerView = container
        
        // Apply initial transform for animation
        container.transform = CGAffineTransform(scaleX: 0.9, y: 0.9)
        
        // Create title label
        let titleLabel = UILabel()
        titleLabel.attributedText = NSAttributedString(string: title, attributes: [.paragraphStyle: paragraphStyle])
        titleLabel.textColor = UIColor.black.withAlphaComponent(0.9)
        titleLabel.font = UIFont.systemFont(ofSize: 17, weight: .bold)
        titleLabel.textAlignment = .center
        titleLabel.numberOfLines = 0
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(titleLabel)
        
        var contentScrollView: UIScrollView?
        var contentLabel: UILabel?
        var textField: UITextField?
        let bodyView: UIView

        if editable {
            let input = UITextField()
            input.text = content
            input.placeholder = placeholderText
            input.font = UIFont.systemFont(ofSize: 15)
            input.textColor = UIColor.black.withAlphaComponent(0.9)
            input.backgroundColor = UIColor(white: 0.96, alpha: 1.0)
            input.layer.cornerRadius = 6
            input.layer.borderWidth = 0.5
            input.layer.borderColor = dividerColor.cgColor
            input.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 10, height: 1))
            input.leftViewMode = .always
            input.rightView = UIView(frame: CGRect(x: 0, y: 0, width: 10, height: 1))
            input.rightViewMode = .always
            input.accessibilityIdentifier = "dimina.modal.input"
            input.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(input)
            self.editableTextField = input
            textField = input
            bodyView = input
        } else {
            // Keep long content inside a dedicated scrolling region while the
            // title and action buttons remain fixed.
            let scrollView = UIScrollView()
            scrollView.alwaysBounceVertical = false
            scrollView.showsHorizontalScrollIndicator = false
            scrollView.translatesAutoresizingMaskIntoConstraints = false
            if #available(iOS 11.0, *) {
                scrollView.contentInsetAdjustmentBehavior = .never
            }
            container.addSubview(scrollView)

            let label = UILabel()
            label.attributedText = NSAttributedString(string: content, attributes: [.paragraphStyle: paragraphStyle])
            label.textColor = UIColor.black.withAlphaComponent(0.5)
            label.font = UIFont.systemFont(ofSize: 17)
            label.textAlignment = .center
            label.numberOfLines = 0
            label.translatesAutoresizingMaskIntoConstraints = false
            scrollView.addSubview(label)
            contentScrollView = scrollView
            contentLabel = label
            bodyView = scrollView
        }
        
        // Create separator line
        let separatorLine = UIView()
        separatorLine.backgroundColor = dividerColor
        separatorLine.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(separatorLine)
        
        // Create buttons container
        let buttonsContainer = UIView()
        buttonsContainer.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(buttonsContainer)
        
        // Create confirm button
        let confirmButton = UIButton(type: .system)
        confirmButton.setTitle(confirmText, for: .normal)
        confirmButton.setTitleColor(UIColor(hexString: confirmColor), for: .normal)
        confirmButton.titleLabel?.font = UIFont.systemFont(ofSize: 17, weight: .bold)
        confirmButton.translatesAutoresizingMaskIntoConstraints = false
        confirmButton.addTarget(self, action: #selector(confirmButtonTapped(_:)), for: .touchUpInside)
        buttonsContainer.addSubview(confirmButton)
        
        // Set up constraints for confirm button and buttons container
        var buttonConstraints = [
            confirmButton.topAnchor.constraint(equalTo: buttonsContainer.topAnchor),
            confirmButton.bottomAnchor.constraint(equalTo: buttonsContainer.bottomAnchor),
            confirmButton.heightAnchor.constraint(equalToConstant: 56)
        ]
        
        // Add cancel button if needed
        if showCancel {
            let cancelButton = UIButton(type: .system)
            cancelButton.setTitle(cancelText, for: .normal)
            cancelButton.setTitleColor(UIColor(hexString: cancelColor), for: .normal)
            cancelButton.titleLabel?.font = UIFont.systemFont(ofSize: 17, weight: .bold)
            cancelButton.translatesAutoresizingMaskIntoConstraints = false
            cancelButton.addTarget(self, action: #selector(cancelButtonTapped(_:)), for: .touchUpInside)
            buttonsContainer.addSubview(cancelButton)
            
            // Add vertical separator between buttons
            let buttonSeparator = UIView()
            buttonSeparator.backgroundColor = dividerColor
            buttonSeparator.translatesAutoresizingMaskIntoConstraints = false
            buttonsContainer.addSubview(buttonSeparator)
            
            // Add constraints for cancel button and separator
            buttonConstraints.append(contentsOf: [
                cancelButton.leadingAnchor.constraint(equalTo: buttonsContainer.leadingAnchor),
                cancelButton.topAnchor.constraint(equalTo: buttonsContainer.topAnchor),
                cancelButton.bottomAnchor.constraint(equalTo: buttonsContainer.bottomAnchor),
                cancelButton.widthAnchor.constraint(equalTo: confirmButton.widthAnchor),
                
                buttonSeparator.topAnchor.constraint(equalTo: buttonsContainer.topAnchor),
                buttonSeparator.bottomAnchor.constraint(equalTo: buttonsContainer.bottomAnchor),
                buttonSeparator.widthAnchor.constraint(equalToConstant: dividerThickness),
                buttonSeparator.leadingAnchor.constraint(equalTo: cancelButton.trailingAnchor),
                
                confirmButton.leadingAnchor.constraint(equalTo: buttonSeparator.trailingAnchor),
                confirmButton.trailingAnchor.constraint(equalTo: buttonsContainer.trailingAnchor)
            ])
        } else {
            // If no cancel button, confirm button takes full width
            buttonConstraints.append(contentsOf: [
                confirmButton.leadingAnchor.constraint(equalTo: buttonsContainer.leadingAnchor),
                confirmButton.trailingAnchor.constraint(equalTo: buttonsContainer.trailingAnchor)
            ])
        }
        
        // Activate button constraints
        NSLayoutConstraint.activate(buttonConstraints)

        // Set up main container constraints
        var containerConstraints = [
            // Container constraints
            container.centerXAnchor.constraint(equalTo: rootView.centerXAnchor),
            container.centerYAnchor.constraint(equalTo: rootView.centerYAnchor),
            container.widthAnchor.constraint(equalTo: rootView.safeAreaLayoutGuide.widthAnchor, multiplier: 0.8),
            container.heightAnchor.constraint(lessThanOrEqualTo: rootView.safeAreaLayoutGuide.heightAnchor, multiplier: 0.9),
            
            // Title constraints
            titleLabel.topAnchor.constraint(equalTo: container.topAnchor, constant: 32),
            titleLabel.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 24),
            titleLabel.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -24),
            
            // Body constraints
            bodyView.topAnchor.constraint(equalTo: titleLabel.bottomAnchor, constant: 16),

            // Separator line constraints
            separatorLine.topAnchor.constraint(equalTo: bodyView.bottomAnchor, constant: editable ? 24 : 32),
            separatorLine.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            separatorLine.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            separatorLine.heightAnchor.constraint(equalToConstant: dividerThickness),
            
            // Buttons container constraints
            buttonsContainer.topAnchor.constraint(equalTo: separatorLine.bottomAnchor),
            buttonsContainer.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            buttonsContainer.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            buttonsContainer.bottomAnchor.constraint(equalTo: container.bottomAnchor)
        ]

        if let textField = textField {
            containerConstraints.append(contentsOf: [
                textField.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 24),
                textField.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -24),
                textField.heightAnchor.constraint(equalToConstant: 40),
            ])
        } else if let contentScrollView = contentScrollView, let contentLabel = contentLabel {
            let contentHeightConstraint = contentScrollView.heightAnchor.constraint(
                equalTo: contentLabel.heightAnchor,
                constant: 0
            )
            contentHeightConstraint.priority = .defaultLow
            containerConstraints.append(contentsOf: [
                contentScrollView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
                contentScrollView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
                contentLabel.topAnchor.constraint(equalTo: contentScrollView.contentLayoutGuide.topAnchor),
                contentLabel.bottomAnchor.constraint(equalTo: contentScrollView.contentLayoutGuide.bottomAnchor),
                contentLabel.leadingAnchor.constraint(equalTo: contentScrollView.contentLayoutGuide.leadingAnchor, constant: 24),
                contentLabel.trailingAnchor.constraint(equalTo: contentScrollView.contentLayoutGuide.trailingAnchor, constant: -24),
                contentLabel.widthAnchor.constraint(equalTo: contentScrollView.frameLayoutGuide.widthAnchor, constant: -48),
                contentHeightConstraint,
            ])
        }
        NSLayoutConstraint.activate(containerConstraints)
    }
    
    // MARK: - Button Actions
    
    @objc private func cancelButtonTapped(_ sender: UIButton) {
        hideModal(confirmed: false)
    }
    
    @objc private func confirmButtonTapped(_ sender: UIButton) {
        hideModal(confirmed: true)
    }
}

// MARK: - UIColor Extension

extension UIColor {
    convenience init(hexString: String) {
        let hex = hexString.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int = UInt64()
        Scanner(string: hex).scanHexInt64(&int)
        let a, r, g, b: UInt64
        switch hex.count {
        case 3: // RGB (12-bit)
            (a, r, g, b) = (255, (int >> 8) * 17, (int >> 4 & 0xF) * 17, (int & 0xF) * 17)
        case 6: // RGB (24-bit)
            (a, r, g, b) = (255, int >> 16, int >> 8 & 0xFF, int & 0xFF)
        case 8: // ARGB (32-bit)
            (a, r, g, b) = (int >> 24, int >> 16 & 0xFF, int >> 8 & 0xFF, int & 0xFF)
        default:
            (a, r, g, b) = (255, 0, 0, 0)
        }
        self.init(red: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: CGFloat(a) / 255)
    }
}
