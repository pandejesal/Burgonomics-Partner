import { auth, db } from "@/core/config/firebase";
import { signInWithEmailAndPassword, signOut, onAuthStateChanged, User } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";

export interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  avatar: string | null;
  role: {
    name: string;
    permissions: string[];
  };
  assignedStoreId?: string;
}

export interface LoginResponse {
  accessToken: string;
  admin: AdminUser;
}

// Canonical admin roles (references/rbac.md, snake_case). login() and
// checkAuthState() both deny unknown roles — a restore path must never be
// more permissive than the login path.
const KNOWN_ADMIN_ROLES = [
  "brand_owner",
  "developer",
  "regional_manager",
  "support",
  "branch_owner",
  "branch_staff",
];

class AdminAuthService {
  async login(email: string, password: string): Promise<LoginResponse> {
    try {
      // Sign in with Firebase Auth
      const userCredential = await signInWithEmailAndPassword(auth, email, password);
      const user = userCredential.user;

      // Check if they are an admin in Firestore
      const adminDocRef = doc(db, "admins", user.uid);
      const adminDocSnap = await getDoc(adminDocRef);

      if (!adminDocSnap.exists()) {
        await signOut(auth);
        throw new Error("Access Denied: You do not have administrative privileges.");
      }

      const adminData = adminDocSnap.data();

      // Loop 7: fail CLOSED on missing/malformed role — the old default
      // granted Developer (top privilege) to any admins/{uid} doc without a
      // role field. Unknown roles deny login; ops must provision explicitly.
      if (!adminData.role || !KNOWN_ADMIN_ROLES.includes(adminData.role)) {
        await signOut(auth);
        throw new Error(
          "Access Denied: admin role is missing or unrecognized — contact Brand to provision access."
        );
      }

      // Suspension: explicit active === false denies login. Same generic
      // credential-failure copy as a wrong password — an unauthenticated
      // caller must not learn whether the account exists, the password was
      // right, or the account is suspended. Placed before the profile build
      // and session tracking below, so nothing is minted or persisted.
      if (adminData.active === false) {
        await signOut(auth);
        throw new Error("Invalid email or password.");
      }

      const adminUser: AdminUser = {
        id: user.uid,
        email: user.email || email,
        fullName: adminData.fullName || "Admin",
        avatar: adminData.avatar || null,
        role: {
          name: adminData.role,
          permissions: Array.isArray(adminData.permissions) ? adminData.permissions : [],
        },
      };

      const accessToken = await user.getIdToken();

      // No client session tracking: admins/{uid}/sessions writes are denied
      // by firestore.rules (server-minted only, and that mint never landed),
      // so the old best-effort setDoc only ever warned. Removed — session
      // state is the Firebase Auth session itself.

      return {
        accessToken,
        admin: adminUser,
      };
    } catch (error: any) {
      if (
        error.code === "auth/invalid-credential" ||
        error.code === "auth/user-not-found" ||
        error.code === "auth/wrong-password"
      ) {
        throw new Error("Invalid email or password.");
      }
      throw error;
    }
  }

  async logout(): Promise<void> {
    // No legacy session-tracking id to drop: client session minting was
    // removed entirely (see login()); the Firebase Auth session is the
    // only session state.
    await signOut(auth);
  }

  async checkAuthState(): Promise<{ admin: AdminUser; accessToken: string } | null> {
    return new Promise((resolve) => {
      const unsubscribe = onAuthStateChanged(auth, async (user: User | null) => {
        unsubscribe();
        if (user) {
          try {
            const adminDocRef = doc(db, "admins", user.uid);
            const adminDocSnap = await getDoc(adminDocRef);

            if (adminDocSnap.exists()) {
              const adminData = adminDocSnap.data();
              // Loop 7: restore path matches login() strictness — an admins
              // doc with a missing/unrecognized role restores nothing
              // (fail closed), never a session with default permissions.
              if (!adminData.role || !KNOWN_ADMIN_ROLES.includes(adminData.role)) {
                resolve(null);
                return;
              }
              // Suspension: a restorable Firebase session for a suspended
              // operator restores nothing — sign out so the next bootstrap
              // does not retry a dead session.
              if (adminData.active === false) {
                try {
                  await signOut(auth);
                } catch {
                  /* best-effort: resolving null is what matters */
                }
                resolve(null);
                return;
              }
              const accessToken = await user.getIdToken();
              resolve({
                admin: {
                  id: user.uid,
                  email: user.email || "",
                  fullName: adminData.fullName || "Admin",
                  avatar: adminData.avatar || null,
                  role: {
                    name: adminData.role,
                    permissions: Array.isArray(adminData.permissions) ? adminData.permissions : [],
                  },
                },
                accessToken,
              });
              return;
            } else {
              resolve(null);
            }
          } catch (e) {
            resolve(null);
          }
        } else {
          resolve(null);
        }
      });
    });
  }
}

export const adminAuthService = new AdminAuthService();
