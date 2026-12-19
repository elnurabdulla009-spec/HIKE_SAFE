// App entry point (package.json "main").
// 1. Persistent key/value storage on phones, BEFORE anything reads the saved language.
// 2. The background GPS task must be defined before anything renders: the OS can launch the
//    app headless just to deliver locations, and an undefined task would drop those fixes.
// Both have a .web.ts twin, so the web demo bundles without SQLite or background tasks.
import './src/lib/nativeStorage';
import './src/lib/locationTask';
import 'expo-router/entry';
