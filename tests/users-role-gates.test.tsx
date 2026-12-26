/**
 * E3 (session 20261129, partner-logic verification, Medium): staff-management
 * controls were rendered for roles the server refuses.
 *
 * `/users` explicitly admits `support` and `regional_manager`, but every staff
 * mutation requires `brand_owner` or `developer` (`/staff/invite`,
 * `/auth/assignRole`, `/auth/revokeRole`, `/auth/suspendStaff`). A support user
 * saw "Onboard Team Member", Edit, Suspend and Revoke, tapped one, and got a
 * 403. The page now hides the invite button and the row actions for those roles.
 *
 * Same node-env render harness as tests/coder-wave2-users-toggle-honesty.test.tsx.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const reactState = vi.hoisted(() => ({
  index: 0,
  overrides: new Map<number, unknown>(),
  setters: [] as Array<(value: unknown) => void>,
}));

const authState = vi.hoisted(() => ({ role: "brand_owner" as string }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const hookIndex = reactState.index;
      reactState.index += 1;
      const setter = vi.fn();
      reactState.setters.push(setter);
      const value = reactState.overrides.has(hookIndex)
        ? reactState.overrides.get(hookIndex)
        : initial;
      return [value, setter];
    },
    useEffect: vi.fn(),
  };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const TABLE_USERS = [
  {
    id: "u1",
    name: "Ramesh Patel",
    email: "ramesh@burgonomics.in",
    phone: "99887 65432",
    role: "branch_staff",
    active: true,
    pinSet: true,
    cityIds: ["Surat"],
  },
];

const useUsersMock = vi.hoisted(() => ({
  data: {
    users: [] as unknown[],
    isLoading: false,
    inviteUser: { mutateAsync: vi.fn(), isPending: false },
    updateUser: { mutateAsync: vi.fn(), isPending: false },
    toggleUserStatus: { mutate: vi.fn() },
    revokeUser: { mutateAsync: vi.fn(), isPending: false },
  },
}));

vi.mock("@/hooks/useUsers", () => ({ useUsers: () => useUsersMock.data }));

vi.mock("@/hooks/useBranches", () => ({
  useBranches: () => ({ branches: [] }),
}));

vi.mock("@/stores/authStore", () => ({
  useAuthStore: () => ({ user: { role: authState.role } }),
}));

vi.mock("@/features/users/components/CreateStaffModal", () => ({
  CreateStaffModal: () => null,
}));

vi.mock("@/components/users/EditUserModal", () => ({
  EditUserModal: () => null,
}));

import { UsersPage } from "@/pages/UsersPage";
import { StaffMemberTable } from "@/features/users/components/StaffMemberTable";
import type { TeamUser } from "@/hooks/useUsers";

function renderPage(role: string): string {
  authState.role = role;
  reactState.index = 0;
  reactState.overrides.clear();
  reactState.setters.length = 0;
  return renderToStaticMarkup(<UsersPage />);
}

describe("staff-management controls match the server role matrix (E3)", () => {
  beforeEach(() => {
    useUsersMock.data.users = TABLE_USERS;
  });

  it("a brand owner still sees the invite button and the row actions", () => {
    const html = renderPage("brand_owner");
    expect(html).toContain("Onboard Team Member");
    expect(html).toContain("Suspend");
    expect(html).toContain("Edit");
  });

  it("a developer still sees them", () => {
    const html = renderPage("developer");
    expect(html).toContain("Onboard Team Member");
    expect(html).toContain("Suspend");
  });

  it.each(["support", "regional_manager"])(
    "a %s sees the roster but no control the server refuses",
    (role) => {
      const html = renderPage(role);
      // The roster itself is readable.
      expect(html).toContain("Ramesh Patel");
      // ...but none of the mutations.
      expect(html).not.toContain("Onboard Team Member");
      expect(html).not.toContain(">Suspend<");
      expect(html).not.toContain(">Re-activate<");
      expect(html).not.toContain("Revoke User Access");
    },
  );

  it("the table itself renders no actions when canManage is false", () => {
    const html = renderToStaticMarkup(
      <StaffMemberTable
        users={TABLE_USERS as unknown as TeamUser[]}
        branches={[]}
        canManage={false}
        onEdit={() => {}}
        onToggleStatus={() => {}}
        onRevoke={() => {}}
      />,
    );
    expect(html).toContain("Ramesh Patel");
    expect(html).not.toContain(">Suspend<");
    expect(html).not.toContain("Revoke User Access");
  });
});

/**
 * The empty-roster copy must not tell a read-only role to use an onboard button
 * the server (and this screen) does not give it.
 */
describe("empty roster copy matches the viewer's authority", () => {
  it.each(["support", "regional_manager"])(
    "a %s is told onboarding is unavailable, not told to click a hidden button",
    (role) => {
      useUsersMock.data.users = [];
      const html = renderPage(role);
      expect(html).toContain("No team members found");
      expect(html).toContain("available only to a brand owner or developer");
      expect(html).not.toContain("Use the &quot;Onboard Team Member&quot; button above");
    },
  );

  it("a brand owner is pointed at the onboard button", () => {
    useUsersMock.data.users = [];
    const html = renderPage("brand_owner");
    expect(html).toContain("Onboard Team Member");
  });
});

/**
 * `lastActiveAt` is the LAST RECORDED activity, never live presence. An "Active:
 * <timestamp>" label read as a live dot and a stale value looked current.
 */
describe("roster activity label", () => {
  it("says Last activity, not Active", () => {
    const html = renderToStaticMarkup(
      <StaffMemberTable
        users={[
          {
            id: "u1",
            name: "Asha",
            email: "asha@example.in",
            role: "branch_staff",
            branchIds: [],
            cityIds: [],
            active: true,
            lastActiveAt: "2026-12-01T10:00:00.000Z",
          } as TeamUser,
        ]}
        branches={[]}
        canManage={false}
        onEdit={vi.fn()}
        onToggleStatus={vi.fn()}
        onRevoke={vi.fn()}
      />,
    );
    expect(html).toContain("Last activity:");
    expect(html).not.toContain(">Active:");
  });
});

/**
 * P-70 (Wave B4): PIN sign-in stays fail-closed, so neither the Users page
 * subtitle nor legacy/demo `pinSet` flags may advertise working PIN login.
 */
describe("staff PIN promises stay honest while PIN sign-in is disabled (P-70)", () => {
  it("UsersPage subtitle does not advertise 4-digit PIN credentials", () => {
    useUsersMock.data.users = TABLE_USERS;
    const html = renderPage("brand_owner");
    expect(html).not.toContain("4-digit PIN credentials");
    expect(html).toContain("PIN sign-in is disabled");
  });

  it("StaffMemberTable omits the PIN Set badge even when a row carries pinSet: true", () => {
    const html = renderToStaticMarkup(
      <StaffMemberTable
        users={TABLE_USERS as unknown as TeamUser[]}
        branches={[]}
        canManage={false}
        onEdit={() => {}}
        onToggleStatus={() => {}}
        onRevoke={() => {}}
      />,
    );
    expect(html).not.toContain("PIN Set");
  });
});
