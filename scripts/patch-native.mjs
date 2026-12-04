// After `cap add android|ios`, registers Vellora as a handler for PDF files
// (Open with… / Share to…) and sets permissions. Idempotent.
import fs from 'fs';

const manifest = 'android/app/src/main/AndroidManifest.xml';
if (fs.existsSync(manifest)) {
  let xml = fs.readFileSync(manifest, 'utf8');
  if (!xml.includes('application/pdf')) {
    const filters = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" android:mimeType="application/pdf" />
                <data android:scheme="file" android:mimeType="application/pdf" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="application/pdf" />
            </intent-filter>`;
    xml = xml.replace(/(<category android:name="android.intent.category.LAUNCHER" \/>\s*<\/intent-filter>)/, `$1${filters}`);
    fs.writeFileSync(manifest, xml);
    console.log('android: PDF intent filters added');
  }
}

const plist = 'ios/App/App/Info.plist';
if (fs.existsSync(plist)) {
  let p = fs.readFileSync(plist, 'utf8');
  if (!p.includes('CFBundleDocumentTypes')) {
    const add = `
	<key>CFBundleDocumentTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeName</key>
			<string>PDF Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>com.adobe.pdf</string>
			</array>
		</dict>
	</array>
	<key>LSSupportsOpeningDocumentsInPlace</key>
	<true/>
	<key>UIFileSharingEnabled</key>
	<true/>
	<key>UISupportsDocumentBrowser</key>
	<false/>
	<key>NSPhotoLibraryUsageDescription</key>
	<string>Vellora uses your photos to insert images and signatures into PDFs.</string>
	<key>NSCameraUsageDescription</key>
	<string>Vellora uses the camera to scan documents and capture signatures.</string>`;
    p = p.replace(/<dict>/, `<dict>${add}`);
    fs.writeFileSync(plist, p);
    console.log('ios: PDF document types added');
  }
}
