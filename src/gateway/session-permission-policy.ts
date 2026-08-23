export const SESSION_PERMISSION_MODE_ROOT_POLICY = {
  message: "permission mode requires a session root; choose Default or a rooted session",
  rejects(permissionMode?: string | null, sessionRoot?: string): boolean {
    return Boolean(permissionMode && !sessionRoot);
  },
};
