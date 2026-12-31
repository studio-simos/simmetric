// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useNavigate } from "@tanstack/react-router";
import { Check, Eye, EyeOff, Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { initializeSchema } from "@simmetric-chat/shared/schemas/system.schema";
import { SimmetricLogo } from "@/components/chat/simmetric-logo";
import { PageActions } from "@/components/layout/page-actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { ApiError } from "@/lib/api";
import { setToken } from "@/lib/auth-token";
import {
  useInitialize,
  useProbeLlm,
  useProbeVector,
  type InitializeConfig,
  type ProbeLlmResult,
  type ProbeVectorResult,
} from "@/queries/use-auth-lifecycle";

/** The measured perimeter of the old wizard: admin → LLM → vector → confirm. */
const STEP_LABELS = [
  "setup.wizard.steps.admin.title",
  "setup.wizard.steps.llm.title",
  "setup.wizard.steps.vector.title",
  "setup.wizard.steps.confirm.title",
] as const;
const STEP_COUNT = STEP_LABELS.length;

const LLM_PROVIDERS = ["ollama", "openai", "anthropic", "openrouter"] as const;
type LlmProvider = (typeof LLM_PROVIDERS)[number];

const VECTOR_PROVIDERS = ["lancedb", "qdrant", "pgvector", "chroma", "milvus"] as const;
type VectorProvider = (typeof VECTOR_PROVIDERS)[number];

interface WizardFields {
  username: string;
  email: string;
  password: string;
  llmProvider: LlmProvider;
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  vectorProvider: VectorProvider;
  vectorUrl: string;
}

const DEFAULT_FIELDS: WizardFields = {
  username: "",
  email: "",
  password: "",
  llmProvider: "ollama",
  llmBaseUrl: "http://localhost:11434",
  llmApiKey: "",
  llmModel: "",
  vectorProvider: "lancedb",
  vectorUrl: "",
};

interface AdminErrors {
  username?: string;
  email?: string;
  password?: string;
}

const showApiKey = (provider: LlmProvider): boolean => provider !== "ollama";
const showVectorUrl = (provider: VectorProvider): boolean => provider !== "lancedb";

export function SetupWizard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const initialize = useInitialize();
  const probeLlm = useProbeLlm();
  const probeVector = useProbeVector();

  const [step, setStep] = useState(0);
  const [fields, setFields] = useState<WizardFields>(DEFAULT_FIELDS);
  const [errors, setErrors] = useState<AdminErrors>({});
  const [showPassword, setShowPassword] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [llmProbe, setLlmProbe] = useState<ProbeLlmResult | null>(null);
  const [vectorProbe, setVectorProbe] = useState<ProbeVectorResult | null>(null);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const announce = useId();
  const passwordId = useId();
  const passwordErrorId = useId();

  const stepTitle = t(STEP_LABELS[step] ?? STEP_LABELS[0]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const set = <K extends keyof WizardFields>(key: K, value: WizardFields[K]): void => {
    setFields((previous) => ({ ...previous, [key]: value }));
    if (key === "llmProvider" || key === "llmBaseUrl" || key === "llmApiKey") {
      setLlmProbe(null);
    }
    if (key === "vectorProvider" || key === "vectorUrl") {
      setVectorProbe(null);
    }
  };

  const validateAdmin = (): boolean => {
    const parsed = initializeSchema.safeParse({
      username: fields.username,
      email: fields.email,
      password: fields.password,
    });
    if (parsed.success) {
      setErrors({});
      return true;
    }
    const fieldErrors = parsed.error.flatten().fieldErrors;
    const next: AdminErrors = {};
    if (fieldErrors.username) next.username = t("setup.wizard.errors.usernameRequired");
    if (fieldErrors.email) next.email = t("setup.wizard.errors.emailInvalid");
    if (fieldErrors.password) next.password = t("setup.wizard.errors.passwordShort", { min: 8 });
    setErrors(next);
    return false;
  };

  const next = (): void => {
    if (step === 0 && !validateAdmin()) return;
    setStep((current) => Math.min(current + 1, STEP_COUNT - 1));
  };

  const back = (): void => {
    setStep((current) => Math.max(current - 1, 0));
  };

  const complete = async (): Promise<void> => {
    setSubmitError(null);
    const config: InitializeConfig = {
      LLM_PROVIDER: fields.llmProvider,
      LLM_MODEL: fields.llmModel || undefined,
      LLM_API_KEY: showApiKey(fields.llmProvider) ? fields.llmApiKey || undefined : undefined,
      // The probe honours this URL for openai/anthropic/openrouter; persist the
      // same value the user tested against instead of silently dropping it.
      LLM_API_BASE_URL:
        fields.llmProvider === "ollama" ? undefined : fields.llmBaseUrl || undefined,
      OLLAMA_BASE_URL:
        fields.llmProvider === "ollama" ? fields.llmBaseUrl || undefined : undefined,
      VECTOR_DB_PROVIDER: fields.vectorProvider,
      VECTOR_DB_URL: showVectorUrl(fields.vectorProvider) ? fields.vectorUrl || undefined : undefined,
    };

    try {
      const result = await initialize.mutateAsync({
        username: fields.username,
        email: fields.email,
        password: fields.password,
        config,
      });
      setToken(result.token);
      toast(t("setup.wizard.success"));
      void navigate({ to: "/", replace: true });
    } catch (cause: unknown) {
      const message =
        cause instanceof ApiError && cause.message ? cause.message : t("common.error");
      setSubmitError(t("setup.wizard.initializeError", { message }));
    }
  };

  const runLlmProbe = async (): Promise<void> => {
    try {
      const result = await probeLlm.mutateAsync({
        provider: fields.llmProvider,
        baseUrl: fields.llmBaseUrl || undefined,
        apiKey: showApiKey(fields.llmProvider) ? fields.llmApiKey || undefined : undefined,
      });
      setLlmProbe(result);
      const first = result.models?.[0];
      if (result.ok && first !== undefined && fields.llmModel === "") {
        set("llmModel", first);
      }
    } catch {
      setLlmProbe({ ok: false });
    }
  };

  const runVectorProbe = async (): Promise<void> => {
    try {
      const result = await probeVector.mutateAsync({
        provider: fields.vectorProvider,
        url: showVectorUrl(fields.vectorProvider) ? fields.vectorUrl || undefined : undefined,
      });
      setVectorProbe(result);
    } catch {
      setVectorProbe({ ok: false });
    }
  };

  const handleStepSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (step === STEP_COUNT - 1) {
      void complete();
      return;
    }
    next();
  };

  const summaryValue = (value: string): string => (value.trim() === "" ? "—" : value);

  return (
    <div className="relative flex min-h-full w-full items-center justify-center bg-background px-4 py-10">
      <div className="absolute top-3 right-3">
        <PageActions className="ml-0" />
      </div>
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex flex-col items-center gap-3">
            <SimmetricLogo className="h-10 w-10" />
            <CardTitle className="text-2xl leading-tight">{t("setup.wizard.title")}</CardTitle>
            <CardDescription>{t("setup.wizard.subtitle")}</CardDescription>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-6">
          <ol aria-label={t("setup.wizard.title")} className="flex items-center justify-center">
            {STEP_LABELS.map((label, index) => {
              const state = index < step ? "complete" : index === step ? "current" : "future";
              return (
                <li key={label} className="flex items-center" aria-current={index === step ? "step" : undefined}>
                  <div className="flex flex-col items-center gap-2">
                    <span
                      aria-label={t(label)}
                      className={[
                        "flex h-6 w-6 items-center justify-center rounded-full border text-xs",
                        state === "future"
                          ? "border-border bg-background text-muted-foreground"
                          : "border-primary bg-primary text-primary-foreground",
                      ].join(" ")}
                    >
                      {state === "complete" ? <Check className="h-3.5 w-3.5" aria-hidden /> : index + 1}
                    </span>
                    <span
                      className={[
                        "hidden text-xs sm:block",
                        state === "current" ? "font-medium text-foreground" : "text-muted-foreground",
                      ].join(" ")}
                    >
                      {t(label)}
                    </span>
                  </div>
                  {index < STEP_COUNT - 1 ? (
                    <span
                      aria-hidden
                      className={[
                        "mx-2 h-0.5 w-8 self-start sm:mt-3",
                        index < step ? "bg-primary" : "bg-border",
                      ].join(" ")}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>

          <p id={announce} aria-live="polite" className="sr-only">
            {t("setup.wizard.stepAnnounce", {
              current: step + 1,
              total: STEP_COUNT,
              title: stepTitle,
            })}
          </p>

          <form onSubmit={handleStepSubmit} className="flex flex-col gap-4">
            <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold leading-tight">
              {stepTitle}
            </h2>

            {step === 0 ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="setup-username">{t("authLifecycle.register.usernameLabel")}</Label>
                  <Input
                    id="setup-username"
                    value={fields.username}
                    autoComplete="username"
                    aria-invalid={errors.username !== undefined}
                    aria-describedby={errors.username ? "setup-username-error" : undefined}
                    onChange={(event) => set("username", event.target.value)}
                  />
                  {errors.username ? (
                    <p id="setup-username-error" className="text-xs text-destructive">
                      {errors.username}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="setup-email">{t("authLifecycle.register.emailLabel")}</Label>
                  <Input
                    id="setup-email"
                    type="email"
                    value={fields.email}
                    autoComplete="email"
                    aria-invalid={errors.email !== undefined}
                    aria-describedby={errors.email ? "setup-email-error" : undefined}
                    onChange={(event) => set("email", event.target.value)}
                  />
                  {errors.email ? (
                    <p id="setup-email-error" className="text-xs text-destructive">
                      {errors.email}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor={passwordId}>
                    {t("authLifecycle.register.passwordLabel")}
                  </Label>
                  <div className="relative">
                    <Input
                      id={passwordId}
                      type={showPassword ? "text" : "password"}
                      value={fields.password}
                      autoComplete="new-password"
                      className="pr-10"
                      aria-invalid={errors.password !== undefined}
                      aria-describedby={errors.password ? passwordErrorId : undefined}
                      onChange={(event) => set("password", event.target.value)}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute top-0 right-0 h-9 w-9"
                      aria-label={
                        showPassword ? t("setup.wizard.hidePassword") : t("setup.wizard.showPassword")
                      }
                      onClick={() => setShowPassword((visible) => !visible)}
                    >
                      {showPassword ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                    </Button>
                  </div>
                  {errors.password ? (
                    <p id={passwordErrorId} className="text-xs text-destructive">
                      {errors.password}
                    </p>
                  ) : null}
                </div>
                <p className="text-sm text-muted-foreground">
                  {t("setup.wizard.steps.admin.desc")}
                </p>
              </div>
            ) : null}

            {step === 1 ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="setup-llm-provider">{t("setup.wizard.steps.llm.title")}</Label>
                  <Select
                    value={fields.llmProvider}
                    onValueChange={(value) => set("llmProvider", value as LlmProvider)}
                  >
                    <SelectTrigger id="setup-llm-provider" aria-label={t("setup.wizard.steps.llm.title")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LLM_PROVIDERS.map((provider) => (
                        <SelectItem key={provider} value={provider}>
                          {provider}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="setup-llm-base-url">{t("setup.wizard.baseUrl")}</Label>
                  <Input
                    id="setup-llm-base-url"
                    value={fields.llmBaseUrl}
                    onChange={(event) => set("llmBaseUrl", event.target.value)}
                  />
                </div>
                {showApiKey(fields.llmProvider) ? (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="setup-llm-api-key">{t("setup.llmApiKey")}</Label>
                    <Input
                      id="setup-llm-api-key"
                      type="password"
                      value={fields.llmApiKey}
                      autoComplete="off"
                      onChange={(event) => set("llmApiKey", event.target.value)}
                    />
                  </div>
                ) : null}
                <div className="flex flex-col gap-2">
                  <Label htmlFor="setup-llm-model">{t("setup.llmModel")}</Label>
                  {llmProbe?.ok === true && (llmProbe.models?.length ?? 0) > 0 ? (
                    <Select
                      value={fields.llmModel}
                      onValueChange={(value) => set("llmModel", value)}
                    >
                      <SelectTrigger id="setup-llm-model" aria-label={t("setup.llmModel")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(llmProbe.models ?? []).map((model) => (
                          <SelectItem key={model} value={model}>
                            {model}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id="setup-llm-model"
                      value={fields.llmModel}
                      placeholder={t("setup.wizard.modelsEmpty")}
                      onChange={(event) => set("llmModel", event.target.value)}
                    />
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={probeLlm.isPending}
                  onClick={() => void runLlmProbe()}
                >
                  {probeLlm.isPending ? (
                    <>
                      <Loader2 className="animate-spin" aria-hidden />
                      {t("setup.wizard.testing")}
                    </>
                  ) : (
                    t("setup.wizard.testConnection")
                  )}
                </Button>
                {llmProbe?.ok === true ? (
                  (llmProbe.models?.length ?? 0) > 0 ? (
                    <p className="flex items-center gap-2 text-sm text-foreground">
                      <Check className="h-4 w-4" aria-hidden />
                      {t("setup.wizard.probeSuccess", { count: llmProbe.models?.length ?? 0 })}
                    </p>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t("setup.wizard.modelsEmptyAfterProbe")}
                    </p>
                  )
                ) : null}
                {llmProbe !== null && llmProbe.ok === false ? (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {t("setup.wizard.probeFailure", {
                        target: fields.llmBaseUrl || fields.llmProvider,
                      })}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}

            {step === 2 ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="setup-vector-provider">
                    {t("setup.wizard.steps.vector.title")}
                  </Label>
                  <Select
                    value={fields.vectorProvider}
                    onValueChange={(value) => set("vectorProvider", value as VectorProvider)}
                  >
                    <SelectTrigger
                      id="setup-vector-provider"
                      aria-label={t("setup.wizard.steps.vector.title")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VECTOR_PROVIDERS.map((provider) => (
                        <SelectItem key={provider} value={provider}>
                          {provider}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {showVectorUrl(fields.vectorProvider) ? (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="setup-vector-url">{t("setup.wizard.vectorUrl")}</Label>
                    <Input
                      id="setup-vector-url"
                      value={fields.vectorUrl}
                      onChange={(event) => set("vectorUrl", event.target.value)}
                    />
                  </div>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={probeVector.isPending}
                  onClick={() => void runVectorProbe()}
                >
                  {probeVector.isPending ? (
                    <>
                      <Loader2 className="animate-spin" aria-hidden />
                      {t("setup.wizard.testing")}
                    </>
                  ) : (
                    t("setup.wizard.testConnection")
                  )}
                </Button>
                {vectorProbe?.ok === true ? (
                  <p className="flex items-center gap-2 text-sm text-foreground">
                    <Check className="h-4 w-4" aria-hidden />
                    {t("setup.wizard.probeSuccessVector")}
                  </p>
                ) : null}
                {vectorProbe !== null && vectorProbe.ok === false ? (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {t("setup.wizard.probeFailure", {
                        target: fields.vectorUrl || fields.vectorProvider,
                      })}
                    </AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}

            {step === 3 ? (
              <div className="flex flex-col gap-4">
                <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">{t("authLifecycle.register.usernameLabel")}</dt>
                  <dd className="break-words">{summaryValue(fields.username)}</dd>
                  <dt className="text-muted-foreground">{t("authLifecycle.register.emailLabel")}</dt>
                  <dd className="break-words">{summaryValue(fields.email)}</dd>
                  <dt className="text-muted-foreground">{t("setup.wizard.steps.llm.title")}</dt>
                  <dd className="break-words">{summaryValue(fields.llmProvider)}</dd>
                  <dt className="text-muted-foreground">{t("setup.llmModel")}</dt>
                  <dd className="break-words">{summaryValue(fields.llmModel)}</dd>
                  <dt className="text-muted-foreground">{t("setup.wizard.steps.vector.title")}</dt>
                  <dd className="break-words">{summaryValue(fields.vectorProvider)}</dd>
                </dl>
                {submitError ? (
                  <Alert variant="destructive">
                    <AlertDescription>{submitError}</AlertDescription>
                  </Alert>
                ) : null}
              </div>
            ) : null}

            <Separator />

            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={step === 0}
                onClick={back}
              >
                {t("setup.wizard.back")}
              </Button>
              <Button type="submit" className="min-h-11" disabled={initialize.isPending}>
                {initialize.isPending
                  ? t("setup.wizard.submitting")
                  : step === STEP_COUNT - 1
                    ? t("setup.wizard.complete")
                    : t("setup.wizard.next")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
