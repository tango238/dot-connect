# Android 版

Firestore と同期する Android アプリ(`android/`)。Web 画面でできることに加えて、
次のことができる。

- **ウィジェット**: 今日やることをホーム画面に出し、その場で完了にする。「＋」で追加
- **期限の通知**: 毎朝8時ごろ、今日が期限のものと期限超過をまとめて1件で知らせる
  (設定で時刻の変更とオフができる)
- **共有から追加**: 他のアプリの「共有」で dot-connect を選ぶと、TODO にできる
- **外観**: 設定で「端末に合わせる」「ライト」「ダーク」を選べる(ウィジェットにも効く)
- **Rex への投入**: Mac で信頼した端末から、TODO を Rex へ投入できる([設定が要る](#rex-への投入))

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

## Rex への投入

Mac で信頼した端末からは、**Mac での確認なしに** TODO を Rex へ投入できる。
投入は Mac 上でエージェントを動かす操作なので、Google アカウントに入れるだけでは
通さず、端末ごとの承認を必要とする。

### 設定

1. `firestore.rules` が変わっているので、ルールを配り直す

   ```bash
   bunx firebase-tools@16 deploy --only firestore:rules
   ```

2. スマホの「設定」→「Rex への投入」→「この端末を登録」。確認コードが出る
3. Mac の設定 →「スマホ同期」に、その端末が「未承認」で出る。**確認コードが
   スマホと同じこと**を確かめて「信頼する」を2回押す
4. スマホの表示が「Mac で承認済みです」に変わる(15秒ほど)

### 使い方

TODO を開いて「▶ Rex に投入」→「投入する」。Mac が受け取るまで15秒ほどかかり、
結果(投入した/できなかった理由)は同じ画面に出る。

- 投入の内容は、Mac の「自動投入」と同じ。**Mac に保存されている作業ディレクトリと
  モデル、既定のプロンプト(タイトルと説明)**で始まる。作業ディレクトリが未設定の
  TODO は投入できないので、先に Mac で設定しておく
- Mac のアプリが動いていて、Rex が使える状態であること。依頼から10分以内に Mac が
  受け取らなければ、投入されない
- 完了した TODO、Mac で「自分でやる」にした TODO、Grill 中・実行中の TODO は投入できない

### 仕組みと注意

- 端末は、取り出せない鍵を自分の中(Android Keystore)に作る。投入の依頼には
  その鍵の署名が付き、Mac は自分が信頼した端末の署名だけを受け付ける。同じ依頼は
  一度しか扱わない
- どの端末を信頼するかは Mac の中だけに記録する。Firebase 側を書き換えても、
  信頼した端末は増えない
- つまり、Google アカウントや接続コードが漏れても、それだけでは投入できない。
  一方、**信頼した端末を、ロックを解除した状態で手にした人は投入できる**。
  端末を失くしたら、Mac の設定で「信頼を取り消す」を押す
- ログアウトすると端末の鍵は消える。もう一度使うには、登録と承認をやり直す
- Mac を複数台つないでいる場合、その端末を信頼した Mac のすべてが投入する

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
| 保存や登録が「反映されませんでした」になる | Rex への投入を使うなら、`firestore.rules` を配り直したか |
| Mac から応答がありませんでした | Mac のアプリが動いていて、設定の「スマホ同期」にエラーが出ていないか |

## 開発

- `./gradlew testDebugUnitTest` でテスト(端末は要らない)
- リポジトリ直下で `bun run test:firebase:android` とすると、エミュレータ上の本物のルールで
  同期を確かめる(PATH の `java` に JDK 25 以上が要る)
- 書き込むレコードの形は、Web 画面・Mac と共通の見本 `tests/fixtures/phone-records.json`
  で確かめている。形を変えるときは `src/cloud/records.ts`、`mobile/src/lib/model.js`、
  `android/.../model/Records.kt` をそろえて直す
