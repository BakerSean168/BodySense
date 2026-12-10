import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { ClipboardList, Plus } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BodyCanvasWorkspace } from "@/features/body-canvas/components/BodyCanvasWorkspace";
import { useBodyExplorerWorkspace } from "@/features/body-explorer/hooks/useBodyExplorerWorkspace";
import { WindowLoading } from "@/features/body-canvas/components/WindowLoading";
import type { BusinessWindowId } from "@/features/body-canvas/model/businessWindows";
import type { ProfileCategoryId } from "@/features/body-canvas/model/profileCategories";
import { PersonIdentityTrigger } from "@/features/body-canvas/windows/person/PersonIdentityTrigger";
import { PersonCategoryMenu } from "@/features/body-canvas/windows/person/PersonCategoryMenu";
import { PersonAddButton } from "@/features/body-canvas/windows/person/PersonAddButton";
import type { ProfileEditable } from "@/stores/profileStore";
import { PersonIdentityPopover } from "@/features/body-canvas/windows/person/PersonIdentityPopover";
import type { LocalRecordDraft } from "./LocalPersonProfile";
import type { EquipmentInventoryPort } from "@/features/profile/services/equipmentService";
import type {
  EmbedBridge,
  LocalProfileFields,
  HostProfileIdentity,
  LocalProfileSnapshot,
  SelectionSnapshot,
} from "./bridge";
import { EmbedErrorBoundary } from "./EmbedErrorBoundary";
const LocalPersonProfile = lazy(() =>
  import("./LocalPersonProfile").then((m) => ({
    default: m.LocalPersonProfile,
  })),
);
const LocalProfileSetup = lazy(() =>
  import("./LocalProfileSetup").then((m) => ({ default: m.LocalProfileSetup })),
);
const WriteClosurePanel = lazy(() =>
  import("./WriteClosurePanel").then((m) => ({ default: m.WriteClosurePanel })),
);
const profileKey = ["bodysense", "local-profile"] as const;

export function CanvasHome({
  bridge,
  selection,
  identity,
  themeMode = "light",
}: {
  bridge: EmbedBridge;
  selection: SelectionSnapshot | null;
  identity?: HostProfileIdentity;
  themeMode?: "light" | "dark";
}) {
  const explorer = useBodyExplorerWorkspace(null);
  const client = useQueryClient();
  const profile = useQuery({
    queryKey: profileKey,
    queryFn: () => bridge.readLocalProfile(),
    // Lazy business windows consume the entire query result, including errors.
    notifyOnChangeProps: "all",
  });
  const [category, setCategory] = useState<ProfileCategoryId>("records");
  const [setup, setSetup] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    if (profile.data?.data.initialized === false && !offered) {
      setOffered(true);
      setSetup(true);
    }
  }, [profile.data, offered]);
  const save = async (fields: LocalProfileFields) => {
    if (!profile.data) throw new Error("PROFILE_UNAVAILABLE");
    const saved = await bridge.saveLocalProfile(profile.data.revision, fields);
    client.setQueryData(profileKey, saved);
    void client.invalidateQueries({ queryKey: ["bodysense", "summary"] });
    setSetup(false);
  };
  const equipmentService = useMemo<EquipmentInventoryPort>(
    () => ({
      list: () => bridge.listLocalEquipment(),
      create: async (input) => {
        const result = await bridge.createLocalEquipment(input);
        void client.invalidateQueries({ queryKey: profileKey });
        return result;
      },
      update: async (id, input) => {
        const result = await bridge.updateLocalEquipment(id, input);
        void client.invalidateQueries({ queryKey: profileKey });
        return result;
      },
    }),
    [bridge, client],
  );
  const saveRecord = async (draft: LocalRecordDraft) => {
    const saved = await bridge.addLocalRecord(draft);
    client.setQueryData(profileKey, saved);
    void client.invalidateQueries({ queryKey: ["bodysense", "summary"] });
  };
  const projectIdentity = (
    snapshot: LocalProfileSnapshot["data"] | undefined,
  ): ProfileEditable => {
    const p = snapshot?.profile;
    return {
      display_name: identity?.displayName || p?.nickname || null,
      avatar_asset_id: null,
      gender: p?.gender === "male" || p?.gender === "female" ? p.gender : null,
      birth_date: p?.birthDate || null,
      locale: null,
      time_zone: p?.timeZone || null,
      unit_preference: p?.unitPreference || null,
    };
  };
  const saveIdentity = async (draft: ProfileEditable) => {
    if (!profile.data) throw new Error("PROFILE_UNAVAILABLE");
    const saved = await bridge.saveLocalIdentity(profile.data.revision, {
      gender: draft.gender ?? "",
      birthDate: draft.birth_date ?? "",
      timeZone: draft.time_zone ?? "",
      unitPreference: draft.unit_preference ?? "",
    });
    client.setQueryData(profileKey, saved);
    return projectIdentity(saved.data);
  };
  const changeRecord = async (
    input: {
      id: string;
      expectedRevision: number;
      statement?: string;
      occurrence?: string;
    },
    remove = false,
  ) => {
    const saved = await bridge.changeLocalRecord(input, remove);
    client.setQueryData(profileKey, saved);
    void client.invalidateQueries({ queryKey: ["bodysense", "summary"] });
  };
  const snapshot = profile.data?.data;
  const embedded = useMemo(
    () => ({
      renderHeader(window: BusinessWindowId) {
        if (window !== "person") return undefined;
        return (
          <div className="bc-window-context bc-person-context">
            <PersonIdentityTrigger
              identity={{
                nickname:
                  identity?.displayName ||
                  snapshot?.profile?.nickname ||
                  "个人档案",
                avatar: identity?.avatar,
              }}
              open={identityOpen}
              onToggle={() => setIdentityOpen(true)}
            />
            <span className="bc-window-context-sep" aria-hidden="true">
              /
            </span>
            <PersonCategoryMenu
              value={category}
              onChange={(next) => {
                setAddOpen(false);
                setIdentityOpen(false);
                setCategory(next);
              }}
              includeMemory
              counts={
                snapshot
                  ? {
                      records: `${snapshot.recordCount} 条`,
                      equipment: `${snapshot.equipmentCount} 件`,
                      habits: `${snapshot.habitCount} 条`,
                    }
                  : undefined
              }
            />
          </div>
        );
      },
      renderActions(window: BusinessWindowId) {
        if (window !== "person") return undefined;
        return (
          <>
            {snapshot?.initialized === false && (
              <button
                type="button"
                className="bc-icon-button bc-header-add"
                title="初始化身体档案"
                aria-label="初始化身体档案"
                onClick={() => {
                  setIdentityOpen(false);
                  setSetup(true);
                }}
              >
                <ClipboardList size={19} />
              </button>
            )}
            {category === "memory" ? (
              <button
                type="button"
                className="bc-icon-button bc-header-add"
                title="添加本地记忆"
                aria-label="添加本地记忆"
                disabled={!snapshot}
                onClick={() => setAddOpen(true)}
              >
                <Plus size={19} />
              </button>
            ) : (
              <PersonAddButton
                category={category}
                disabled={!snapshot}
                onAdd={() => {
                  setIdentityOpen(false);
                  setAddOpen(true);
                }}
              />
            )}
          </>
        );
      },
      renderWindow(window: BusinessWindowId) {
        return (
          <EmbedErrorBoundary key={window}>
            <Suspense fallback={<WindowLoading label="正在读取身体记录" />}>
              {window === "person" ? (
                <LocalPersonProfile
                  key={category}
                  query={profile}
                  category={category}
                  bridge={bridge}
                  identityOverlay={
                    identityOpen && snapshot ? (
                      <PersonIdentityPopover
                        onClose={() => setIdentityOpen(false)}
                        local={{
                          value: projectIdentity(snapshot),
                          displayName:
                            identity?.displayName ||
                            snapshot.profile?.nickname ||
                            "个人档案",
                          save: saveIdentity,
                          onQuestionnaire: () => setSetup(true),
                        }}
                      />
                    ) : undefined
                  }
                  onEdit={() => setIdentityOpen(true)}
                  addOpen={addOpen}
                  onAddOpenChange={setAddOpen}
                  equipmentService={equipmentService}
                  onSaveRecord={saveRecord}
                  onChangeRecord={changeRecord}
                />
              ) : window === "training" || window === "diagnosis" ? (
                <div className="body-plugin-window-content">
                  <WriteClosurePanel
                    bridge={bridge}
                    selection={selection}
                    section={window === "training" ? "training" : "assessment"}
                  />
                </div>
              ) : null}
            </Suspense>
          </EmbedErrorBoundary>
        );
      },
    }),
    [
      bridge,
      selection,
      profile,
      snapshot,
      category,
      setup,
      identity,
      identityOpen,
      addOpen,
      equipmentService,
      client,
    ],
  );
  return (
    <div
      className={`body-canvas-theme bc-local-embed-root${themeMode === "dark" ? " bc-dark" : ""}`}
    >
      <BodyCanvasWorkspace
        bodyState={null}
        bodyExplorer={explorer}
        chat={null}
        onOpenProfile={() => setSetup(true)}
        embedded={embedded}
        hostThemeMode={themeMode}
      />
      {setup && profile.data && (
        <EmbedErrorBoundary>
          <Suspense fallback={<WindowLoading label="正在打开个人资料" />}>
            <LocalProfileSetup
              initial={profile.data.data.profile ?? {}}
              bridge={bridge}
              onSave={save}
              onClose={() => setSetup(false)}
            />
          </Suspense>
        </EmbedErrorBoundary>
      )}
    </div>
  );
}
