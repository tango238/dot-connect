package net.techsquare.dotconnect

import android.app.Application
import android.content.Context
import com.google.firebase.FirebaseApp
import net.techsquare.dotconnect.notify.Reminder

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        Reminder.schedule(this)
    }
}

/** google-services.json を入れずにビルドした APK では false。 */
fun firebaseReady(context: Context): Boolean = FirebaseApp.getApps(context).isNotEmpty()
