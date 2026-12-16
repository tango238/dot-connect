// 全セッションの端末と、その中のプログラムの状態を1回の `rex do` で集める Lua。
// 端末ごとに CLI を起動すると、画面のポーリングのたびに数十プロセスになる。
//
// - ブロックのメソッドは、接続がそのセッションに attach していないと 409 になる。
// - 集めている最中に閉じられたもの(404)は飛ばす。それ以外の失敗は全体を
//   失敗させる: 「読めなかった」を「無い」と報告すると、statusSync が生きて
//   いるセッションの紐づけを外してしまう。
export const SNAPSHOT_SCRIPT = `
local TERMINAL = "com.superlogical.terminal"
local function try(method, args)
  local result, err = rex.call(method, args)
  if result ~= nil then return result end
  if string.find(tostring(err), "status=404", 1, true) then return nil end
  error(method .. ": " .. tostring(err), 0)
end
local panes = {}
for _, session in ipairs(try("session.list", {}).sessions or {}) do
  local sid = session.session_id
  if try("session.attach", { session_id = sid }) then
    local list = try("session.list_blocks", { session_id = sid })
    for _, block in ipairs(list and list.blocks or {}) do
      if block.creator_name == TERMINAL and block.window_id then
        local target = { session_id = sid, block_id = block.block_id }
        target.method = "program_status"
        local status = try("block.method", target)
        target.method = "process"
        local process = status and try("block.method", target)
        if process then
          panes[#panes + 1] = {
            session_id = sid, window_id = block.window_id, block_id = block.block_id,
            records = status.records, foreground = process.foreground, ancestors = process.ancestors,
          }
        end
      end
    end
    try("session.detach", { session_id = sid })
  end
end
return { panes = panes }
`
