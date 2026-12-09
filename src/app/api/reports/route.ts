import { NextRequest, NextResponse } from "next/server";
import {
  deletePeriodReport,
  deleteWeeklyReport,
  listPeriodReports,
  listWeeklyReports,
} from "@/lib/db";

// 阶段复盘报告:GET 列表(默认 monthly,传 ?kind=weekly 拉周报);DELETE 删除。
export async function GET(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get("kind") === "weekly" ? "weekly" : "monthly";
  const limitRaw = Number(req.nextUrl.searchParams.get("limit") ?? 12);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : 12;
  if (kind === "weekly") {
    return NextResponse.json({ reports: listWeeklyReports(limit) });
  }
  const reports = listPeriodReports("monthly", limit);
  return NextResponse.json({ reports });
}

export async function DELETE(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get("kind") === "weekly" ? "weekly" : "monthly";
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }
  if (kind === "weekly") {
    deleteWeeklyReport(id);
  } else {
    deletePeriodReport(id);
  }
  return NextResponse.json({ ok: true });
}
