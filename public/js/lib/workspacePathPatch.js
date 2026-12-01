// Decides what (if anything) to send for workspacePath from the TODO
// create/edit form's optional workspace field.
//
// Confirmed backend contract for POST/PATCH /api/todos(/:id):
//   - omitted            -> no change (POST: left unset)
//   - a path string      -> trimmed and saved
//   - "" or whitespace   -> treated as null (never a 400)
//   - explicit null (PATCH only) -> clears a previously-set path
//
// Create and edit need different behavior for an emptied field: on
// create there's nothing to clear, so omit the key entirely (same as
// never having touched the field). On edit, an emptied field is a
// deliberate "remove the saved path" — omitting would mean "leave it
// unchanged", which is the wrong request-shape for a clear even though
// the backend would coerce a bare '' to null the same way; sending an
// explicit `null` makes the intent unambiguous at the call site.

export function buildWorkspacePathCreatePatch(rawValue) {
  const trimmed = rawValue.trim()
  return trimmed ? { workspacePath: trimmed } : {}
}

export function buildWorkspacePathEditPatch(rawValue) {
  const trimmed = rawValue.trim()
  return { workspacePath: trimmed || null }
}

// 追加の作業ディレクトリ(1行に1つの textarea)。空行と前後の空白は落とす。
// 重複や作業ディレクトリとの重なりはサーバー(todoRepo.ts)が除く。
export function parseWorkspacePathLines(rawValue) {
  return rawValue
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

// 作業ディレクトリと同じ作成/編集の分け方: 作成では空なら送らず、編集では
// 空にしたことを [] で明示する(省略は「変えない」になる)。
export function buildAdditionalWorkspacePathsCreatePatch(rawValue) {
  const paths = parseWorkspacePathLines(rawValue)
  return paths.length > 0 ? { additionalWorkspacePaths: paths } : {}
}

export function buildAdditionalWorkspacePathsEditPatch(rawValue) {
  return { additionalWorkspacePaths: parseWorkspacePathLines(rawValue) }
}

/** 登録済みから選んだパスを textarea の末尾に足す(既にあれば何もしない)。 */
export function appendWorkspacePathLine(rawValue, path) {
  const lines = parseWorkspacePathLines(rawValue)
  return lines.includes(path) ? rawValue : [...lines, path].join('\n')
}
