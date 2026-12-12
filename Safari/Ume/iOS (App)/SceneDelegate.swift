//
//  SceneDelegate.swift
//  iOS (App)
//
//  Created by Justin Garcia on 2026/07/30.
//

import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let _ = (scene as? UIWindowScene) else { return }
        NotificationCenter.default.addObserver(forName: AnswerStore.didChangeLocally, object: nil, queue: .main) { _ in
            CloudSync.shared.syncInBackground(reason: .localChange)
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        CloudSync.shared.syncInBackground(reason: .activate)
        ServiceAttestation.refreshInBackground()
    }

}
