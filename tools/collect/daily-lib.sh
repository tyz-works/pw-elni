# daily.sh から source する関数。単体でテストできるように分けてある
# （tools/collect/daily-lib.test.mjs）。

# 収集の前に「作業ツリーが綺麗か」を見るための判定。標準出力に、収集を
# 妨げる変更を git status --porcelain の形で出す。何も出なければ綺麗。
#
# 見るのは次の 2 つだけ:
#   - tracked ファイルの変更（どこであっても。未コミットの修正の上に
#     収集結果を積むと commit に紛れ込む）
#   - data/ 配下の未追跡（収集が書く場所。collect/auto 側の同名ファイルと
#     ぶつかる原因になる）
# .claude/ のような収集と無関係な未追跡は見ない。他のツールが主 checkout に
# 残したものでバッチが毎朝止まるのを避けるため。
collect_blocking_changes() {
  {
    git status --porcelain --untracked-files=no
    git status --porcelain --untracked-files=all -- data/
  } | sort -u
}
