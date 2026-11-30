import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    userRole: "mentor" as string,
    userCollegeId: "col_1" as string,
    student: null as any,
    attendance: [] as any[],
    examMarks: [] as any[],
    academicTracker: [] as any[],
    skillTracker: [] as any[],
    achievements: [] as any[],
    multiRoleLogs: [] as any[],
    authError: null as any
  };

  const db = {
    get: async (sql: string, params: any[] = []) => {
      if (sql.includes("FROM students")) {
        return state.student;
      }
      return null;
    },
    multiQuery: async (queries: { sql: string; params?: any[] }[]) => {
      return queries.map((q) => {
        if (q.sql.includes("FROM student_attendance")) return state.attendance;
        if (q.sql.includes("FROM student_exam_marks")) return state.examMarks;
        if (q.sql.includes("FROM student_academic_tracker")) return state.academicTracker;
        if (q.sql.includes("FROM student_tracker")) return state.skillTracker;
        if (q.sql.includes("FROM student_achievements")) return state.achievements;
        if (q.sql.includes("FROM student_concerns_log")) return state.multiRoleLogs;
        return [];
      });
    }
  };

  return { state, db };
});

vi.mock("@/lib/db", () => ({ getDb: async () => h.db }));
vi.mock("@/lib/migrations", () => ({ ensureMigration: async () => {} }));
vi.mock("@/lib/authGuard", () => ({
  requireAuth: async () => {
    if (h.state.authError) return { errorResponse: h.state.authError };
    return {
      auth: {
        user: {
          id: "m_1",
          role: h.state.userRole,
          college_id: h.state.userCollegeId,
          reference_id: "mentor_1"
        }
      }
    };
  }
}));

const { GET } = await import("@/app/api/mentor/students/[id]/profile/route");

describe("GET /api/mentor/students/[id]/profile", () => {
  beforeEach(() => {
    h.state.userRole = "mentor";
    h.state.userCollegeId = "col_1";
    h.state.authError = null;
    h.state.student = {
      id: "std_101",
      name: "Aakash Kumar",
      email: "aakash@college.edu",
      phone: "9876543210",
      avatar: "https://example.com/aakash.png",
      register_number: "REG101",
      roll_number: "CS01",
      college_id: "col_1",
      college_name: "Institute of Technology",
      classGroup: "CSE-A",
      department: "Computer Science",
      semester: "Semester 5"
    };
    h.state.attendance = [
      { id: "att_1", dateStr: "2026-11-20", status: "Present", course: "Data Structures", time: "09:00 AM" },
      { id: "att_2", dateStr: "2026-11-21", status: "Present", course: "Data Structures", time: "09:00 AM" },
      { id: "att_3", dateStr: "2026-11-22", status: "Absent", course: "Data Structures", time: "09:00 AM" }
    ];
    h.state.examMarks = [
      { id: "sem_1", marks_obtained: 45, max_marks: 50, grade: "A", remarks: "Excellent", exam_name: "Midterm Exam", subject: "Data Structures" }
    ];
    h.state.academicTracker = [
      { id: "sat_1", week_number: 1, task_name: "Binary Search Trees", assignment_marks: 20, quiz_marks: 10, total_marks: 30, submission_url: "https://github.com/code" }
    ];
    h.state.skillTracker = [
      { id: "st_1", week_number: 1, marks: 85, viva_assessment: "Good problem solving" }
    ];
    h.state.achievements = [
      { id: "ach_1", title: "Smart India Hackathon Winner", badge: "Winner", date_str: "2026-10-15" }
    ];
    h.state.multiRoleLogs = [
      {
        id: "log_1",
        mentor_name: "Ravi Kumar (MENTOR)",
        mentor_id: "mentor_1",
        category: "marks",
        title: "Viva Performance",
        details: "Strong in recursion, need to improve trees",
        metrics_json: JSON.stringify({ marksObtained: 85, weakTopics: "Trees" }),
        created_at: "2026-11-20T10:00:00Z"
      },
      {
        id: "log_2",
        mentor_name: "Suresh (CM)",
        mentor_id: "cm_1",
        category: "complaint",
        title: "Dress code observation",
        details: "Student was reminded regarding lab formal attire",
        created_at: "2026-11-22T14:30:00Z"
      },
      {
        id: "log_3",
        mentor_name: "Priya (KAM)",
        mentor_id: "kam_1",
        category: "placement",
        title: "TCS Mock Interview Review",
        details: "Interview cleared with distinction",
        created_at: "2026-11-25T11:00:00Z"
      }
    ];
  });

  it("returns full 360 profile for valid student", async () => {
    const res = await GET(new Request("http://localhost/api/mentor/students/std_101/profile"), {
      params: Promise.resolve({ id: "std_101" })
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.student.name).toBe("Aakash Kumar");
    expect(body.student.phone).toBe("9876543210");
    expect(body.student.register_number).toBe("REG101");

    // Attendance summary calculation: 2 Present out of 3 sessions = 67%
    expect(body.attendance.summary.totalSessions).toBe(3);
    expect(body.attendance.summary.presentCount).toBe(2);
    expect(body.attendance.summary.absentCount).toBe(1);
    expect(body.attendance.summary.percentage).toBe(67);

    // Exam marks
    expect(body.examMarks).toHaveLength(1);
    expect(body.examMarks[0].exam_name).toBe("Midterm Exam");

    // Tasks & Tracker
    expect(body.academicTracker).toHaveLength(1);
    expect(body.academicTracker[0].task_name).toBe("Binary Search Trees");

    // Achievements
    expect(body.achievements).toHaveLength(1);
    expect(body.achievements[0].title).toBe("Smart India Hackathon Winner");

    // Multi-role logs tagged with correct role labels
    expect(body.multiRoleLogs).toHaveLength(3);
    expect(body.multiRoleLogs[0].roleLabel).toBe("Mentor");
    expect(body.multiRoleLogs[0].metrics.weakTopics).toBe("Trees");

    expect(body.multiRoleLogs[1].roleLabel).toBe("Campus Manager (CM)");
    expect(body.multiRoleLogs[1].title).toBe("Dress code observation");

    expect(body.multiRoleLogs[2].roleLabel).toBe("Key Account Manager (KAM)");
    expect(body.multiRoleLogs[2].title).toBe("TCS Mock Interview Review");
  });

  it("returns 404 when student does not exist", async () => {
    h.state.student = null;
    const res = await GET(new Request("http://localhost/api/mentor/students/unknown/profile"), {
      params: Promise.resolve({ id: "unknown" })
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.message).toContain("not found");
  });

  it("returns 403 when mentor tries to access student outside their college", async () => {
    h.state.userCollegeId = "col_999";
    const res = await GET(new Request("http://localhost/api/mentor/students/std_101/profile"), {
      params: Promise.resolve({ id: "std_101" })
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.message).toContain("outside your college scope");
  });
});
