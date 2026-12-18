import { staffRpc } from "@/lib/staff-rpc";
import type {
  Database,
  SupabaseClient,
} from "@gtr/supabase-client";
import {
  buildBusinessCardPayload,
  buildIdCardPayload,
  buildPayslipExportPayload,
  toRenderBrandedDocBody,
  type BrandedBusinessCardInput,
  type BrandedDocKind,
  type BrandedIdCardInput,
  type BrandedPayslipInput,
  type DocumentCurrency,
} from "@gtr/documents";
import {
  requireSession,
  type StorefrontResult,
} from "@/lib/customer-storefront";
import { buildBrandedDocHeaders } from "@/lib/branded-doc-headers";

export { requireSession };

export type AttendanceEventType =
  Database["public"]["Enums"]["attendance_event_type"];

export type EmployeeOption = {
  id: string;
  employee_code: string;
  full_name: string;
  status: string;
};

export async function resolveSelfEmployeeId(
  client: SupabaseClient,
): Promise<StorefrontResult<string | null>> {
  const { data, error } = await client.rpc("current_employee_id");
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: data ?? null };
}

export async function listEmployees(
  client: SupabaseClient,
): Promise<StorefrontResult<EmployeeOption[]>> {
  const { data, error } = await client
    .from("employees")
    .select("id, employee_code, full_name, status")
    .order("employee_code")
    .limit(200);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as EmployeeOption[]) ?? [] };
}

export async function clockAttendance(
  client: SupabaseClient,
  args: {
    employeeId: string;
    eventType: AttendanceEventType;
    notes?: string;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("clock_attendance", {
    p_employee_id: args.employeeId,
    p_event_type: args.eventType,
    p_notes: args.notes || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Clock event returned no id." };
  return { ok: true, data };
}

export async function attendanceHoursInPeriod(
  client: SupabaseClient,
  args: {
    employeeId: string;
    periodStart: string;
    periodEnd: string;
  },
): Promise<StorefrontResult<number>> {
  const { data, error } = await client.rpc("attendance_hours_in_period", {
    p_employee_id: args.employeeId,
    p_period_start: args.periodStart,
    p_period_end: args.periodEnd,
  });
  if (error) return { ok: false, error: error.message };
  const hours = typeof data === "number" ? data : Number(data);
  if (!Number.isFinite(hours)) {
    return { ok: false, error: "Hours lookup returned a non-numeric value." };
  }
  return { ok: true, data: hours };
}

export type PayrollLineOption = {
  id: string;
  employee_id: string;
  gross_amount: number;
  deductions_amount: number;
  net_amount: number;
  currency: Database["public"]["Enums"]["currency_code"];
  payroll_run_id: string;
  funded_at?: string | null;
  payment_journal_id?: string | null;
};

export type PayrollDeductionOption = {
  id: string;
  payroll_line_id: string;
  label: string;
  amount: number;
};

export async function listOpenPayrollLines(
  client: SupabaseClient,
): Promise<StorefrontResult<PayrollLineOption[]>> {
  const { data, error } = await client
    .from("payroll_lines")
    .select(
      "id, employee_id, gross_amount, deductions_amount, net_amount, currency, payroll_run_id, funded_at, payment_journal_id",
    )
    .order("created_at", { ascending: false })
    .limit(80);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as PayrollLineOption[]) ?? [] };
}

export async function listPayrollDeductions(
  client: SupabaseClient,
  payrollLineId: string,
): Promise<StorefrontResult<PayrollDeductionOption[]>> {
  const { data, error } = await client
    .from("payroll_deduction_lines")
    .select("id, payroll_line_id, label, amount")
    .eq("payroll_line_id", payrollLineId)
    .order("created_at", { ascending: true });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as PayrollDeductionOption[]) ?? [] };
}

/** Manual/custom deduction only — no PAYE/NSSA/statutory tax UI. */
export async function addPayrollDeduction(
  client: SupabaseClient,
  args: { payrollLineId: string; label: string; amount: number },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("add_payroll_deduction", {
    p_payroll_line_id: args.payrollLineId,
    p_label: args.label,
    p_amount: args.amount,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "add_payroll_deduction returned no id." };
  return { ok: true, data };
}

export type HrGradeOption = {
  id: string;
  code: string;
  title: string;
  sort_order: number;
};

export type HrRoleOption = {
  id: string;
  title: string;
  department: string | null;
  parent_role_id: string | null;
  grade_id: string;
  pay_frequency: string;
  module_access: unknown;
  default_staff_role?: string | null;
  is_active: boolean;
  hr_grades?: { code: string; title: string } | null;
};

export async function listHrGrades(
  client: SupabaseClient,
): Promise<StorefrontResult<HrGradeOption[]>> {
  const { data, error } = await client
    .from("hr_grades")
    .select("id, code, title, sort_order")
    .eq("is_active", true)
    .order("sort_order");
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as HrGradeOption[]) ?? [] };
}

export async function listHrRoles(
  client: SupabaseClient,
): Promise<StorefrontResult<HrRoleOption[]>> {
  const { data, error } = await client
    .from("hr_roles")
    .select(
      "id, title, department, parent_role_id, grade_id, pay_frequency, module_access, default_staff_role, is_active, hr_grades ( code, title )",
    )
    .eq("is_active", true)
    .order("title");
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []).map((row) => {
    const grade = Array.isArray(row.hr_grades)
      ? (row.hr_grades[0] ?? null)
      : (row.hr_grades ?? null);
    return { ...row, hr_grades: grade } as HrRoleOption;
  });
  return { ok: true, data: rows };
}

export async function createHrGrade(
  client: SupabaseClient,
  args: { code: string; title: string; sortOrder?: number },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("create_hr_grade", {
    p_code: args.code,
    p_title: args.title,
    p_sort_order: args.sortOrder ?? 100,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "create_hr_grade returned no id." };
  return { ok: true, data };
}

export async function createHrRole(
  client: SupabaseClient,
  args: {
    title: string;
    gradeId: string;
    parentRoleId?: string | null;
    department?: string | null;
    payFrequency?: string;
    moduleAccess?: string[];
    defaultStaffRole?: string | null;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("create_hr_role", {
    p_title: args.title,
    p_grade_id: args.gradeId,
    p_parent_role_id: args.parentRoleId || undefined,
    p_department: args.department || undefined,
    p_pay_frequency: args.payFrequency || "monthly",
    p_module_access: args.moduleAccess ?? [],
    p_default_staff_role: args.defaultStaffRole || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "create_hr_role returned no id." };
  return { ok: true, data };
}

export async function archiveHrRole(
  client: SupabaseClient,
  roleId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("archive_hr_role", {
    p_role_id: roleId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "archive_hr_role returned no id." };
  return { ok: true, data };
}

export type HrOnboardingStage =
  Database["public"]["Enums"]["hr_onboarding_stage"];

export type HrOnboardingDraft = {
  id: string;
  employee_id: string | null;
  stage: HrOnboardingStage;
  payload: Record<string, unknown>;
  banking_json: Record<string, unknown> | null;
  health_json: Record<string, unknown> | null;
  completed_at: string | null;
  updated_at: string;
};

export async function listHrOnboardingDrafts(
  client: SupabaseClient,
): Promise<StorefrontResult<HrOnboardingDraft[]>> {
  const { data, error } = await client
    .from("hr_onboarding_drafts")
    .select(
      "id, employee_id, stage, payload, banking_json, health_json, completed_at, updated_at",
    )
    .is("completed_at", null)
    .order("updated_at", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  return {
    ok: true,
    data: ((data ?? []) as HrOnboardingDraft[]).map((d) => ({
      ...d,
      payload: (d.payload as Record<string, unknown>) ?? {},
      banking_json: (d.banking_json as Record<string, unknown>) ?? null,
      health_json: (d.health_json as Record<string, unknown>) ?? null,
    })),
  };
}

export async function saveHrOnboardingStage(
  client: SupabaseClient,
  args: {
    draftId?: string | null;
    stage: HrOnboardingStage;
    payload?: Record<string, unknown>;
    bankingJson?: Record<string, unknown> | null;
    healthJson?: Record<string, unknown> | null;
    employeeId?: string | null;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("save_hr_onboarding_stage", {
    p_draft_id: args.draftId || undefined,
    p_stage: args.stage,
    p_payload: args.payload ?? {},
    p_banking_json: args.bankingJson ?? undefined,
    p_health_json: args.healthJson ?? undefined,
    p_employee_id: args.employeeId || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "save_hr_onboarding_stage returned no id." };
  return { ok: true, data };
}

export async function completeHrOnboarding(
  client: SupabaseClient,
  draftId: string,
): Promise<StorefrontResult<Record<string, unknown>>> {
  const { data, error } = await client.rpc("complete_hr_onboarding", {
    p_draft_id: draftId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data || typeof data !== "object") {
    return { ok: false, error: "complete_hr_onboarding returned no payload." };
  }
  return { ok: true, data: data as Record<string, unknown> };
}

export type HrOnboardingAuthChannel = {
  channel: "email" | "sms" | "whatsapp";
  status: "sent" | "stub" | "failed" | "skipped";
  outbox_id?: string;
  error?: string;
};

export type HrOnboardingCreateAuthResult = {
  employee_id: string;
  user_id: string;
  created: boolean;
  must_change_password: boolean;
  staff_role?: string | null;
  channels: HrOnboardingAuthChannel[];
};

/**
 * Edge Admin create/link when complete_hr_onboarding left user_id null.
 * Never returns the temp password — delivery is outbox/gateway only.
 */
export async function createHrOnboardingAuthUser(
  client: SupabaseClient,
  employeeId: string,
): Promise<StorefrontResult<HrOnboardingCreateAuthResult>> {
  const { data, error } = await client.functions.invoke(
    "hr-onboarding-create-auth",
    { body: { employee_id: employeeId } },
  );
  if (error) {
    return { ok: false, error: error.message };
  }
  const body = data as Record<string, unknown> | null;
  if (!body || body.ok !== true || typeof body.user_id !== "string") { // nosemgrep: dial.no-body-identity -- Edge function response body, not request input
    const errMsg =
      typeof body?.error === "string"
        ? body.error
        : "hr-onboarding-create-auth failed.";
    return { ok: false, error: errMsg };
  }
  return {
    ok: true,
    data: {
      employee_id: String(body.employee_id ?? employeeId),
      user_id: body.user_id, // nosemgrep: dial.no-body-identity -- Edge function response body, not request input
      created: Boolean(body.created),
      must_change_password: Boolean(body.must_change_password ?? true),
      staff_role:
        typeof body.staff_role === "string" ? body.staff_role : null,
      channels: Array.isArray(body.channels)
        ? (body.channels as HrOnboardingAuthChannel[])
        : [],
    },
  };
}

/** Manual deduction payslip path — creates payslips row; PDF via render-branded-doc. */
export async function exportPayslip(
  client: SupabaseClient,
  payrollLineId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("export_payslip", {
    p_payroll_line_id: payrollLineId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "export_payslip returned no id." };
  return { ok: true, data };
}

export type HrPayslipScheduleRow = {
  id: string;
  pay_frequency: Database["public"]["Enums"]["hr_pay_frequency"];
  cron_expr: string;
  last_run_at: string | null;
  next_run_at: string | null;
  is_active: boolean;
  cash_account_code: string | null;
  currency: Database["public"]["Enums"]["currency_code"];
  default_exchange_rate: number;
  auto_fund: boolean;
};

export type FundPayrollResult = {
  payroll_run_id: string;
  funded_count: number;
  skipped_count: number;
  accrual_journal_id: string | null;
  payment_journal_id: string | null;
  total_net: number;
  currency: string;
  cash_account_code: string;
  payslip_ids: string[];
};

export async function listPayrollFundingEmployees(client: SupabaseClient): Promise<StorefrontResult<EmployeeOption[]>> {
  const { data, error } = await staffRpc(client, "list_payroll_funding_employees");
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: Array.isArray(data) ? data as EmployeeOption[] : [] };
}

export async function listHrPayslipSchedules(
  client: SupabaseClient,
): Promise<StorefrontResult<HrPayslipScheduleRow[]>> {
  const { data, error } = await client
    .from("hr_payslip_schedules")
    .select(
      "id, pay_frequency, cron_expr, last_run_at, next_run_at, is_active, cash_account_code, currency, default_exchange_rate, auto_fund",
    )
    .order("pay_frequency");
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as HrPayslipScheduleRow[]) ?? [] };
}

export async function upsertHrPayslipSchedule(
  client: SupabaseClient,
  args: {
    payFrequency: Database["public"]["Enums"]["hr_pay_frequency"];
    cronExpr?: string;
    nextRunAt?: string | null;
    isActive?: boolean;
    cashAccountCode?: string;
    currency?: Database["public"]["Enums"]["currency_code"];
    defaultExchangeRate?: number;
    autoFund?: boolean;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await staffRpc(client, "upsert_hr_payslip_schedule", {
    p_pay_frequency: args.payFrequency,
    p_cron_expr: args.cronExpr,
    p_next_run_at: args.nextRunAt ?? undefined,
    p_is_active: args.isActive,
    p_cash_account_code: args.cashAccountCode,
    p_currency: args.currency,
    p_default_exchange_rate: args.defaultExchangeRate,
    p_auto_fund: args.autoFund,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "upsert_hr_payslip_schedule returned no id." };
  return { ok: true, data: String(data) };
}

/** Fund from cash GL (Dr 5200/Cr 2150 then Dr 2150/Cr cash) + export_payslip. No ContiPay. */
export async function fundPayrollLines(
  client: SupabaseClient,
  args: {
    payrollLineIds: string[];
    cashAccountCode?: string;
    entryDate?: string;
  },
): Promise<StorefrontResult<FundPayrollResult>> {
  const { data, error } = await staffRpc(client, "fund_payroll_lines", {
    p_payroll_line_ids: args.payrollLineIds,
    p_cash_account_code: args.cashAccountCode ?? "1100",
    p_entry_date: args.entryDate,
  });
  if (error) return { ok: false, error: error.message };
  if (!data || typeof data !== "object") {
    return { ok: false, error: "fund_payroll_lines returned no payload." };
  }
  const row = data as Record<string, unknown>;
  const payslipIds = Array.isArray(row.payslip_ids)
    ? row.payslip_ids.map((x) => String(x))
    : [];
  return {
    ok: true,
    data: {
      payroll_run_id: String(row.payroll_run_id ?? ""),
      funded_count: Number(row.funded_count ?? 0),
      skipped_count: Number(row.skipped_count ?? 0),
      accrual_journal_id: row.accrual_journal_id
        ? String(row.accrual_journal_id)
        : null,
      payment_journal_id: row.payment_journal_id
        ? String(row.payment_journal_id)
        : null,
      total_net: Number(row.total_net ?? 0),
      currency: String(row.currency ?? "USD"),
      cash_account_code: String(row.cash_account_code ?? "1100"),
      payslip_ids: payslipIds,
    },
  };
}

export async function fundPayrollRun(
  client: SupabaseClient,
  args: {
    payrollRunId: string;
    cashAccountCode?: string;
    entryDate?: string;
    employeeIds?: string[];
  },
): Promise<StorefrontResult<FundPayrollResult>> {
  const { data, error } = await staffRpc(client, "fund_payroll_run_selected", {
    p_payroll_run_id: args.payrollRunId,
    p_cash_account_code: args.cashAccountCode ?? "1100",
    p_entry_date: args.entryDate,
    p_employee_ids: args.employeeIds,
  });
  if (error) return { ok: false, error: error.message };
  if (!data || typeof data !== "object") {
    return { ok: false, error: "fund_payroll_run returned no payload." };
  }
  const row = data as Record<string, unknown>;
  const payslipIds = Array.isArray(row.payslip_ids)
    ? row.payslip_ids.map((x) => String(x))
    : [];
  return {
    ok: true,
    data: {
      payroll_run_id: String(row.payroll_run_id ?? ""),
      funded_count: Number(row.funded_count ?? 0),
      skipped_count: Number(row.skipped_count ?? 0),
      accrual_journal_id: row.accrual_journal_id
        ? String(row.accrual_journal_id)
        : null,
      payment_journal_id: row.payment_journal_id
        ? String(row.payment_journal_id)
        : null,
      total_net: Number(row.total_net ?? 0),
      currency: String(row.currency ?? "USD"),
      cash_account_code: String(row.cash_account_code ?? "1100"),
      payslip_ids: payslipIds,
    },
  };
}

export async function listSubmittedPayrollRuns(
  client: SupabaseClient,
): Promise<
  StorefrontResult<
    Array<{
      id: string;
      document_number: string | null;
      period_start: string;
      period_end: string;
      currency: Database["public"]["Enums"]["currency_code"];
      total_net: number;
      status: string;
    }>
  >
> {
  const { data, error } = await client
    .from("payroll_runs")
    .select(
      "id, document_number, period_start, period_end, currency, total_net, status",
    )
    .eq("status", "submitted")
    .order("period_end", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  return {
    ok: true,
    data: (data as Array<{
      id: string;
      document_number: string | null;
      period_start: string;
      period_end: string;
      currency: Database["public"]["Enums"]["currency_code"];
      total_net: number;
      status: string;
    }>) ?? [],
  };
}

async function downloadBrandedDocPdf(
  accessToken: string,
  kind: BrandedDocKind,
  payload: Record<string, unknown>,
  filename: string,
): Promise<StorefrontResult<true>> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  if (!base) {
    return { ok: false, error: "NEXT_PUBLIC_SUPABASE_URL not configured." };
  }
  const res = await fetch(`${base}/functions/v1/render-branded-doc`, {
    method: "POST",
    headers: buildBrandedDocHeaders(
      accessToken,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ),
    body: JSON.stringify(toRenderBrandedDocBody(kind, payload as never)),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    return { ok: false, error: `PDF render failed: ${errText}` };
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return { ok: true, data: true };
}

/** Payslip PDF — gross − manual deductions only (no PAYE/NSSA). */
export async function downloadBrandedPayslipPdf(
  accessToken: string,
  input: BrandedPayslipInput,
): Promise<StorefrontResult<true>> {
  const payload = buildPayslipExportPayload(input);
  return downloadBrandedDocPdf(
    accessToken,
    "payslip",
    payload as unknown as Record<string, unknown>,
    `payslip-${payload.employeeCode || "staff"}.pdf`,
  );
}

/** CR80 ID card PDF (85.6×54 mm). No fiscal QR. */
export async function downloadBrandedIdCardPdf(
  accessToken: string,
  input: BrandedIdCardInput,
): Promise<StorefrontResult<true>> {
  const payload = buildIdCardPayload(input);
  return downloadBrandedDocPdf(
    accessToken,
    "id_card",
    payload as unknown as Record<string, unknown>,
    `id-card-${payload.employeeCode || "staff"}.pdf`,
  );
}

/** Business card PDF (90×50 mm). */
export async function downloadBrandedBusinessCardPdf(
  accessToken: string,
  input: BrandedBusinessCardInput,
): Promise<StorefrontResult<true>> {
  const payload = buildBusinessCardPayload(input);
  return downloadBrandedDocPdf(
    accessToken,
    "business_card",
    payload as unknown as Record<string, unknown>,
    `business-card-${payload.employeeCode || "staff"}.pdf`,
  );
}

export type { DocumentCurrency };

export async function setCustomerMarketingOptIn(
  client: SupabaseClient,
  args: { customerId: string; optIn: boolean },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("set_customer_marketing_opt_in", {
    p_customer_id: args.customerId,
    p_opt_in: args.optIn,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "set_customer_marketing_opt_in returned no id." };
  }
  return { ok: true, data };
}
