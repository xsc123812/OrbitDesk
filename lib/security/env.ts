const common = new Set(("PATH PATHEXT SYSTEMROOT WINDIR COMSPEC USERPROFILE HOME HOMEDRIVE HOMEPATH " +
  "TEMP TMP TMPDIR APPDATA LOCALAPPDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMDATA USERNAME USERDOMAIN " +
  "LANG LC_ALL TERM SHELL HTTP_PROXY HTTPS_PROXY NO_PROXY SSL_CERT_FILE NODE_EXTRA_CA_CERTS").split(" "));

export function childEnv(...extras:string[]) {
  const allowed = new Set([...common,...extras]);
  return {NODE_ENV:process.env.NODE_ENV,...Object.fromEntries(Object.entries(process.env).filter(([k,v]) =>
    v!==undefined && allowed.has(k.toUpperCase()))) as Record<string,string>};
}
