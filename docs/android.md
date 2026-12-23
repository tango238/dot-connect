# Android 版

Firestore と同期する Android アプリ(`android/`)。Web 画面でできることに加えて、
次のことができる。

- **ウィジェット**: 今日やることをホーム画面に出し、その場で完了にする。「＋」で追加
- **期限の通知**: 毎朝8時ごろ、今日が期限のものと期限超過をまとめて1件で知らせる
  (設定で時刻の変更とオフができる)
- **共有から追加**: 他のアプリの「共有」で dot-connect を選ぶと、TODO にできる
- **外観**: 設定で「端末に合わせる」「ライト」「ダーク」を選べる(ウィジェットにも効く)

Android 10 以上。Play ストアには出さず、自分でビルドした APK を入れる。
**先に [スマホ同期の設定](firebase.md)を済ませておくこと。**

## 初回の設定

Mac に [Android Studio](https://developer.android.com/studio) を入れておく。
以下のコマンドは `android/` フォルダで実行する。

```bash
cd android
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export PATH="$JAVA_HOME/bin:$PATH"
export ANDROID_HOME="$HOME/Library/Android/sdk"
```

### 1. 署名鍵を作る

```bash
keytool -genkeypair -v -keystore release.jks -alias dot-connect \
  -keyalg RSA -keysize 4096 -validity 10000
```

`android/keystore.properties` を作り、決めたパスワードを書く。

```properties
storeFile=release.jks
storePassword=決めたパスワード
keyAlias=dot-connect
keyPassword=決めたパスワード
```

どちらもコミットされない。**`release.jks` とパスワードは別の場所にも控えておく。**
失くすと上書き更新ができず、アプリを消して入れ直すことになる(同期済みの TODO は
消えない)。

### 2. Firebase に登録する

1. 署名鍵の SHA-1 を表示する

   ```bash
   keytool -list -v -keystore release.jks -alias dot-connect | grep SHA1
   ```

2. Firebase コンソール → プロジェクトの設定 → マイアプリ → アプリを追加 → Android
   - パッケージ名: `net.techsquare.dotconnect`
   - デバッグ用の署名証明書 SHA-1: 上で表示した値
3. `google-services.json` をダウンロードし、`android/app/` に置く(コミットされない)

SHA-1 を登録した**後の** `google-services.json` を使うこと。後から登録したときは
取り直す。

### 3. ビルドして入れる

```bash
./gradlew assembleRelease
```

`android/app/build/outputs/apk/release/app-release.apk` ができる。スマホを USB で
つなぎ(開発者向けオプションの「USB デバッグ」をオン)、次で入れる。

```bash
"$ANDROID_HOME/platform-tools/adb" install -r app/build/outputs/apk/release/app-release.apk
```

更新するときも同じ。ファイル名が `app-release-unsigned.apk` になったら、
`keystore.properties` が読めていない。

### 4. 使い始める

1. アプリを開き、`allowedUsers` に登録した Google アカウントでログインする
2. 通知の許可を求められたら許可する
3. ホーム画面の長押し →「ウィジェット」→ dot-connect を置く

## 動き方

- 同期・圏外での編集・編集がぶつかったときの扱いは [Web 画面と同じ](firebase.md#動き方)
- ウィジェットは、アプリやウィジェットでの操作ならすぐ変わる。Mac での変更が
  出るのは最大30分後(アプリを開けばすぐ)
- 通知は端末の省電力のため、数分から十数分ずれることがある。件数が0なら出さない
- ロック画面で内容を隠す設定にしている場合、通知は件数だけになる

## うまくいかないとき

| 表示 | 確かめること |
| --- | --- |
| Firebase の設定がありません | `android/app/google-services.json` を置いてビルドし直す |
| ログインできませんでした | SHA-1 を登録したか。登録後に `google-services.json` を取り直したか |
| このアカウントは許可されていません | `allowedUsers` のドキュメント ID がメールアドレスと一致しているか |
| 通知が来ない | 端末の設定でアプリの通知と、バッテリーの「制限なし」を確かめる |

## 開発

- `./gradlew testDebugUnitTest` でテスト(端末は要らない)
- リポジトリ直下で `bun run test:firebase:android` とすると、エミュレータ上の本物のルールで
  同期を確かめる(PATH の `java` に JDK 25 以上が要る)
- 書き込むレコードの形は、Web 画面・Mac と共通の見本 `tests/fixtures/phone-records.json`
  で確かめている。形を変えるときは `src/cloud/records.ts`、`mobile/src/lib/model.js`、
  `android/.../model/Records.kt` をそろえて直す
