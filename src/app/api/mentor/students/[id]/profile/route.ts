export const maxDuration = 30;
export const dynamic = "force-dynamic";
export const revalidate = 0;

import { NextResponse } from "next/server";
import { getDb, type QueryFailure } from "@/lib/db";
import { requireAuth } from "@/lib/authGuard";
import { ensureMigration } from "@/lib/migrations";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { auth, errorResponse } = await requireAuth(request, {
      allowedRoles: ["mentor", "cm", "kam", "admin"],
      checkCsrf: false
    });
    if (errorResponse || !auth) {
      return errorResponse || NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    if (!id) {
      return NextResponse.json({ success: false, message: "Student ID is required" }, { status: 400 });
    }

    await ensureMigration("student_concerns_log_table");
    await ensureMigration("student_achievements_table");
    const db = await getDb();

    // 1. Fetch Student Core Profile
    const student = await db.get(
      `SELECT st.*, c.name as college_name
       FROM students st
       LEFT JOIN colleges c ON st.college_id = c.id
       WHERE st.id = ? OR st.roll_number = ? OR st.register_number = ?
       LIMIT 1`,
      [id, id, id]
    );

    if (!student) {
      return NextResponse.json({ success: false, message: "Student record not found" }, { status: 404 });
    }

    const studentId = student.id;
    const rollNo = student.roll_number || "";
    const regNo = student.register_number || "";
    const studentEmail = (student.email || "").toLowerCase().trim();
    const collegeId = student.college_id || "";

    // Role-based scope verification: if user is mentor or CM, ensure they have access to this college
    const userRole = (auth.user.role || "").toLowerCase();
    const userCollegeId = auth.user.college_id || (auth.user as any).collegeId;
    if (userRole === "mentor" && userCollegeId && collegeId && userCollegeId !== collegeId) {
      return NextResponse.json({ success: false, message: "Forbidden: Student outside your college scope" }, { status: 403 });
    }

    const validIds = Array.from(new Set([studentId, rollNo, regNo].filter(Boolean)));
    const placeholders = validIds.map(() => "?").join(",");

    const queries = [
      // 1. Attendance records
      {
        sql: `SELECT sa.id, sa.dateStr, sa.status, sa.markedBy, sa.timestamp,
                     s.course as subject, s.time, s.day, s.location, s.shift
              FROM student_attendance sa
              LEFT JOIN slots s ON sa.slotId = s.id
              WHERE sa.studentId IN (${placeholders})
              ORDER BY sa.dateStr DESC, sa.timestamp DESC
              LIMIT 100`,
        params: validIds
      },
      // 2. Exam Marks joined with exam schedules
      {
        sql: `SELECT sem.id, sem.marks_obtained, sem.max_marks, sem.grade, sem.remarks, sem.evaluated_by, sem.created_at,
                     es.exam_name, es.subject, es.exam_type, es.date_str as exam_date, es.max_marks as schedule_max_marks
              FROM student_exam_marks sem
              LEFT JOIN exam_schedules es ON sem.exam_id = es.id
              WHERE sem.student_id = ?
              ORDER BY sem.created_at DESC
              LIMIT 50`,
        params: [studentId]
      },
      // 3. Weekly Academic Tracker (Tasks & Submissions)
      {
        sql: `SELECT sat.id, sat.class_group, sat.subject, sat.week_number, sat.attendance_status,
                     sat.submission_url, sat.quiz_marks, sat.assessment_marks, sat.assignment_marks,
                     sat.total_marks, sat.feedback, sat.graded_by, sat.updated_at,
                     wat.task_name, wat.task_pdf_url, wat.task_date
              FROM student_academic_tracker sat
              LEFT JOIN weekly_academic_tasks wat
                ON LOWER(sat.class_group) = LOWER(wat.class_group)
               AND LOWER(sat.subject) = LOWER(wat.subject)
               AND sat.week_number = wat.week_number
              WHERE sat.student_id = ? OR LOWER(sat.student_email) = ?
              ORDER BY sat.week_number DESC, sat.updated_at DESC
              LIMIT 50`,
        params: [studentId, studentEmail]
      },
      // 4. Student Skill Tracker Viva & Assignments
      {
        sql: `SELECT id, class_group, subject, week_number, submission_url, viva_assessment, marks, graded_by, updated_at
              FROM student_tracker
              WHERE student_id = ?
              ORDER BY week_number DESC
              LIMIT 50`,
        params: [studentId]
      },
      // 5. Student Achievements
      {
        sql: `SELECT id, college_id, title, topic, participation_type, team_name, achievement_level,
                     organizer, category, description, date_str, badge, reward_prize, event_name, proof_link
              FROM student_achievements
              WHERE (student_ids LIKE ? OR student_ids LIKE ? OR student_ids LIKE ?)
              ORDER BY date_str DESC
              LIMIT 30`,
        params: [`%${studentId}%`, `%${rollNo}%`, `%${regNo}%`]
      },
      // 6. Multi-Role Observation Logs from Mentor, CM, and KAM
      {
        sql: `SELECT id, college_id, mentor_id, mentor_name, student_id, student_name, student_reg_no,
                     department, class_group, subject, category, title, details, metrics_json, status,
                     created_at, updated_at
              FROM student_concerns_log
              WHERE student_id = ? OR student_reg_no = ?
              ORDER BY created_at DESC
              LIMIT 100`,
        params: [studentId, regNo || studentId]
      }
    ];

    const failures: QueryFailure[] = [];
    const [
      attendanceRows = [],
      examMarksRows = [],
      academicTrackerRows = [],
      skillTrackerRows = [],
      achievementsRows = [],
      multiRoleLogsRows = []
    ] = await db.multiQuery(queries, failures);

    // Compute Attendance Summary
    const totalSessions = attendanceRows.length;
    let presentCount = 0;
    let absentCount = 0;
    let lateCount = 0;

    for (const record of attendanceRows) {
      const st = String(record.status || "").toLowerCase();
      if (st === "present") presentCount++;
      else if (st === "absent") absentCount++;
      else if (st === "late") lateCount++;
    }
    const attendancePercentage = totalSessions > 0
      ? Math.round(((presentCount + lateCount * 0.5) / totalSessions) * 100)
      : 100;

    // Parse Multi-Role Logs and tag Author Role cleanly
    const parsedLogs = multiRoleLogsRows.map((log: any) => {
      let metrics = {};
      if (log.metrics_json) {
        try {
          metrics = typeof log.metrics_json === "string" ? JSON.parse(log.metrics_json) : log.metrics_json;
        } catch {
          metrics = {};
        }
      }

      const authorName = String(log.mentor_name || "");
      let roleLabel = "Mentor";
      if (authorName.includes("(CM)") || log.mentor_id?.startsWith("cm_") || log.mentor_id?.startsWith("cam_")) {
        roleLabel = "Campus Manager (CM)";
      } else if (authorName.includes("(KAM)") || log.mentor_id?.startsWith("kam_")) {
        roleLabel = "Key Account Manager (KAM)";
      } else if (authorName.includes("(ADMIN)") || log.mentor_id?.startsWith("admin_")) {
        roleLabel = "Admin";
      }

      return {
        ...log,
        metrics,
        roleLabel
      };
    });

    return NextResponse.json({
      success: true,
      student: {
        id: student.id,
        name: student.name,
        email: student.email,
        phone: student.phone || "",
        avatar: student.avatar || "",
        register_number: student.register_number || "",
        roll_number: student.roll_number || "",
        college_id: student.college_id,
        college_name: student.college_name || "Institution Campus",
        classGroup: student.classGroup || student.classgroup || "",
        department: student.department || "General",
        semester: student.semester || "Semester 1",
        section: student.section || "",
        shift: student.shift || "Day",
        batch_start_year: student.batch_start_year || null,
        batch_end_year: student.batch_end_year || null
      },
      attendance: {
        summary: {
          totalSessions,
          presentCount,
          absentCount,
          lateCount,
          percentage: attendancePercentage
        },
        records: attendanceRows
      },
      examMarks: examMarksRows,
      academicTracker: academicTrackerRows,
      skillTracker: skillTrackerRows,
      achievements: achievementsRows,
      multiRoleLogs: parsedLogs,
      timestamp: new Date().toISOString()
    });
  } catch (error: any) {
    console.error("GET /api/mentor/students/[id]/profile error:", error);
    return NextResponse.json({ success: false, message: error?.message || "Failed to load student profile" }, { status: 500 });
  }
}
