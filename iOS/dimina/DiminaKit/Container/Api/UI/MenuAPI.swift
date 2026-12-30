//
//  MenuAPI.swift
//  dimina
//
//  Created by DosLin on 2025/5/10.
//

import Foundation
import UIKit

enum DMPMenuButtonLayout {
    static let capsuleSize = CGSize(width: 87, height: 32)
    static let trailingSpacing: CGFloat = 10
    static let navigationBarContentHeight: CGFloat = 44
    static let titleTrailingGap: CGFloat = 13
    static func verticalInset(isLandscape: Bool) -> CGFloat {
        (navigationBarContentHeight - capsuleSize.height) / 2 + (isLandscape ? 2 : -2)
    }
    static var titleTrailingInset: CGFloat {
        trailingSpacing + capsuleSize.width + titleTrailingGap
    }

    static func rect(
        windowWidth: CGFloat,
        statusBarHeight: CGFloat,
        safeAreaTop: CGFloat,
        isLandscape: Bool = false
    ) -> CGRect {
        let top = max(statusBarHeight, safeAreaTop)
            + verticalInset(isLandscape: isLandscape)
        let right = max(windowWidth - trailingSpacing, capsuleSize.width)
        return CGRect(
            x: right - capsuleSize.width,
            y: top,
            width: capsuleSize.width,
            height: capsuleSize.height
        )
    }
}

/**
 * UI - Menu API
 */
public class MenuAPI: DMPContainerApi {
    
    // API method names
    private static let GET_MENU_BUTTON_BOUNDING_CLIENT_RECT = "getMenuButtonBoundingClientRect"
    
    // Get menu button bounding client rect
    @BridgeMethod(GET_MENU_BUTTON_BOUNDING_CLIENT_RECT)
    var getMenuButtonBoundingClientRect: DMPBridgeMethodHandler = { param, env, callback in
        if env.isEmbedded {
            return DMPSyncResult(["width": 0, "height": 0, "top": 0, "right": 0, "bottom": 0, "left": 0, "x": 0, "y": 0])
        }
        let menuButtonInfo = DMPUIManager.readWindow { MenuAPI.getMenuButtonBoundingClientRect() }
        return DMPSyncResult(menuButtonInfo.toDictionary())
    }
    
    static func getMenuButtonBoundingClientRect() -> DMPMap {
        let displayInfo = DMPUIManager.shared.getDeviceDisplayInfo()
        let windowWidth = displayInfo["windowWidth"] as? CGFloat
            ?? DMPUIManager.getCurrentWindow()?.bounds.width
            ?? UIScreen.main.bounds.width
        let statusBarHeight = DMPUIManager.shared.getStatusBarHeight()
        let safeAreaTop = DMPUIManager.shared.getSafeAreaInsets().top
        let bounds = DMPUIManager.getCurrentWindow()?.bounds ?? UIScreen.main.bounds
        let rect = DMPMenuButtonLayout.rect(
            windowWidth: windowWidth,
            statusBarHeight: statusBarHeight,
            safeAreaTop: safeAreaTop,
            isLandscape: bounds.width > bounds.height
        )
        
        let menuButtonInfo = DMPMap([
            "width": rect.width,
            "height": rect.height,
            "top": rect.minY,
            "right": rect.maxX,
            "bottom": rect.maxY,
            "left": rect.minX,
            "x": rect.minX,
            "y": rect.minY
        ])
        
        return menuButtonInfo
    }
}
