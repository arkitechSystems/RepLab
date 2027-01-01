import UIKit
import Capacitor

// Apps built with the iOS 27 SDK must use the scene life cycle or iOS closes
// them at launch (RepLab 1.4.0 did). Registered in Info.plist under
// UIApplicationSceneManifest.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    // UIKit fills this in from Main.storyboard (UISceneStoryboardFile). Don't
    // create a window here: a second one would start the web app twice.
    var window: UIWindow?

    // With scenes, iOS delivers links here instead of to AppDelegate.
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
