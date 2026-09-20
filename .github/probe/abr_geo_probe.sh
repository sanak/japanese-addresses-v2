#!/bin/bash
# ABR 配信CDN の地域制限を、実行元の公開IPから検証する。
# 期待値: 日本国内 -> 200 / 国外 -> 403
# どの環境(ローカル/CloudShell/Lambda/CodeBuild/GitHub Actions)でも同じ出力になるようにする。

set -u

CDN_ZIP="https://data.address-br.digital.go.jp/mt_town/city/mt_town_city372013.csv.zip"
HUB_API="https://dataset.address-br.digital.go.jp/api/search/v1/collections/all/items?limit=1"

echo "================ ABR geo probe ================"
echo "date: $(date -u '+%Y-%m-%dT%H:%M:%SZ')"

# --- 実行元の公開IPと、その国判定 ---
EGRESS_IP=$(curl -sS --max-time 15 https://checkip.amazonaws.com 2>/dev/null | tr -d '[:space:]')
echo "egress_ip: ${EGRESS_IP:-UNKNOWN}"
if [ -n "${EGRESS_IP:-}" ]; then
  # ipinfo.io は認証なしで country を返す(レート制限あり)
  GEO=$(curl -sS --max-time 15 "https://ipinfo.io/${EGRESS_IP}/json" 2>/dev/null \
        | tr -d ' "' | grep -E '^(country|org|region):' | tr '\n' ' ')
  echo "egress_geo: ${GEO:-UNKNOWN}"
fi
echo "-----------------------------------------------"

# --- 本命: 配信CDN (地域制限ありとされる) ---
echo "[1] CDN zip (data.address-br.digital.go.jp)"
CDN_OUT=$(curl -sS --max-time 30 -o /tmp/abr_probe_body -w '%{http_code} %{size_download} %{remote_ip}' "$CDN_ZIP" 2>&1)
echo "    result: $CDN_OUT   (http_code size remote_ip)"
CDN_CODE=$(echo "$CDN_OUT" | awk '{print $1}')
if [ "$CDN_CODE" != "200" ]; then
  echo "    body(先頭400文字):"
  head -c 400 /tmp/abr_probe_body 2>/dev/null | sed 's/^/      /'
  echo
fi
echo "    response headers:"
curl -sS --max-time 30 -o /dev/null -D - "$CDN_ZIP" 2>/dev/null \
  | grep -i -E '^(HTTP/|x-cache|via|x-amz-cf-pop|server|content-length)' | sed 's/^/      /'
echo "-----------------------------------------------"

# --- 対照: 検索API (地域制限なしとされる) ---
echo "[2] Hub search API (dataset.address-br.digital.go.jp)"
HUB_CODE=$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' "$HUB_API" 2>&1)
echo "    http_code: $HUB_CODE"
echo "==============================================="

# --- 判定 ---
echo
if [ "$CDN_CODE" = "200" ]; then
  echo "VERDICT: PASS - この実行元から ABR 配信CDN を取得できる"
  exit 0
elif [ "$CDN_CODE" = "403" ]; then
  echo "VERDICT: BLOCKED - この実行元は 403 で拒否された"
  exit 10
else
  echo "VERDICT: UNKNOWN - http_code=$CDN_CODE (地域制限以外の要因の可能性)"
  exit 20
fi
