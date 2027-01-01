/** The iPhone app carries the page inside it and talks to the home server (VITE_HOME_URL, set when it is built). */
import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.caulfieldengineering.calorietracker',
  appName: 'Calorie Tracker',
  webDir: 'dist',
  ios: { contentInset: 'never', backgroundColor: '#f1ebdd' },
}
export default config
