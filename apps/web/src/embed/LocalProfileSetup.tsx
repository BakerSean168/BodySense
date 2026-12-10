import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { OnboardingWizard } from "@/features/profile/components/onboarding/OnboardingWizard";
import { buildOnboardingPayload } from "@/features/profile/components/onboarding/onboardingSteps";
import type { LocalProfileFields, EmbedBridge } from "./bridge";
import { LocalAttachmentCategory } from "./LocalAttachmentCategory";

/** The original sixteen-question flow, with a local-only submission port. */
export function LocalProfileSetup({
  initial,
  onSave,
  onClose,
  bridge,
}: {
  initial: LocalProfileFields;
  onSave: (profile: LocalProfileFields) => Promise<void>;
  onClose: () => void;
  bridge: EmbedBridge;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="bc-embedded-onboarding"
        style={{
          position: "fixed",
          inset: 0,
          width: "100%",
          height: "100%",
          maxWidth: "none",
          maxHeight: "none",
          transform: "none",
          translate: "none",
          animation: "none",
        }}
      >
        <DialogTitle className="sr-only">初始化身体档案</DialogTitle>
        <OnboardingWizard
          local={{
            initial: {
              gender:
                initial.gender === "male" || initial.gender === "female"
                  ? initial.gender
                  : "",
              birth_date: initial.birthDate ?? "",
              height_cm: initial.heightCm,
              weight_kg: initial.weightKg,
              discomfort_regions: initial.discomfortAreas ?? [],
            },
            save: async (answers) => {
              const p = buildOnboardingPayload(answers);
              await onSave({
                ...initial,
                gender: p.profile.gender,
                birthDate: p.profile.birth_date,
                heightCm: p.body_metrics.height_cm,
                weightKg: p.body_metrics.weight_kg,
                activity: p.lifestyle.activity.summary,
                sleep: p.lifestyle.sleep.summary,
                exercise: p.lifestyle.exercise.summary,
                nutrition: p.lifestyle.nutrition.summary,
                substances: p.lifestyle.substances.summary,
                injuryHistory: p.injury_history,
                discomfortAreas: p.discomfort_areas,
              });
            },
            upload: (
              <div className="grid gap-4">
                <p className="text-sm text-muted-foreground">
                  可选。文件仅保存在当前 Profile，暂不自动分析或 OCR。
                </p>
                <LocalAttachmentCategory
                  bridge={bridge}
                  category="reports"
                  inline
                />
                <LocalAttachmentCategory
                  bridge={bridge}
                  category="media"
                  inline
                />
              </div>
            ),
            onClose,
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
