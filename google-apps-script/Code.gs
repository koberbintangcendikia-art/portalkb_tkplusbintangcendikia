/**
 * BACKEND PORTAL INTEGRASI SEKOLAH BINTANG CENDIKIA
 * CORE ROUTER, SECURITY ENGINES, & DATABASE HANDLER
 */

const SPREADSHEET_ID = "1PJlK-xwGuV7daujunViPwrJPCQXusbvyeKpIxJ1I_SM";
const SPREADSHEET = SpreadsheetApp.openById(SPREADSHEET_ID);

// Fungsi memanggil file HTML index utama (untuk testing langsung di Google)
function doGet(e) {
  return ContentService.createTextOutput('Layanan API Portal KB-TK Plus Bintang Cendikia. Silakan buka alamat portal resmi Netlify.')
    .setMimeType(ContentService.MimeType.TEXT);
}

// Fungsi utama penangkap data POST dari tampilan web lokal/localhost
function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    return jsonOut(dispatchAction(req));
  } catch (err) {
    return jsonOut({ ok: false, error: "Server Crash: " + err.message });
  }
}

// Dipanggil langsung oleh halaman index.html melalui google.script.run.
function apiFromHtml(req) {
  try {
    // Google Sheets dapat mengembalikan objek Date; ubah menjadi teks
    // sebelum hasil dikirim ke browser melalui google.script.run.
    const result = dispatchAction(req);
    return sanitizeForClient(result);
  } catch (err) {
    return { ok: false, error: "Kesalahan server: " + err.message };
  }
}

// Mengubah Date dan nilai non-serializable menjadi bentuk aman untuk browser.
function sanitizeForClient(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeForClient);
  }
  if (value && typeof value === "object") {
    const clean = {};
    Object.keys(value).forEach(key => {
      clean[key] = sanitizeForClient(value[key]);
    });
    return clean;
  }
  if (typeof value === "undefined") return null;
  return value;
}

// Menyamakan alias aksi dari beberapa versi tampilan portal.
function normalizePortalAction(value) {
  const raw = String(value || "").trim();
  const compact = raw.replace(/[\s_-]/g, "").toLowerCase();
  const aliases = {
    "login": "login",
    "logout": "logout",
    "getunitdata": "getUnitData",
    "addteacher": "addTeacher",
    "addstudent": "addStudent",
    "updatestudentstatus": "updateStudentStatus",
    "updatestudent": "updateStudent",
    "addteacherattendance": "addTeacherAttendance",
    "addstudentattendance": "addStudentAttendance",
    "setsessionquota": "setSessionQuota",
    "setmonthlyquota": "setMonthlySessionQuota",
    "setmonthlysessionquota": "setMonthlySessionQuota",
    "addmonthlysessionquota": "setMonthlySessionQuota",
    "deductsession": "deductSession",
    "addbill": "addBill",
    "paybill": "payBill",
    "addreplacement": "addReplacement",
    "addprogress": "addProgress",
    "getstudentprogressbynisn": "getStudentProgressByNisn"
  };
  return aliases[compact] || raw;
}

// Satu router dipakai oleh doPost dan google.script.run agar format data konsisten.
function dispatchAction(req) {
  req = req || {};
  // Normalisasi nama aksi agar variasi penamaan dari frontend lama tetap dikenali.
  const action = normalizePortalAction(req.action);
  if (action === "login") return handleLogin(req);
  if (action === "getStudentProgressByNisn") return handleGetProgressByNisn(req);

  // Semua fungsi staf wajib memakai token sesi yang diterbitkan setelah login.
  const auth = getAuthenticatedUser(req.token);
  if (!auth) return { ok: false, error: "Sesi login tidak valid atau sudah kedaluwarsa. Silakan login kembali.", code: "AUTH_REQUIRED" };
  req.authUser = auth;
  if (action === "logout") { revokeSession(req.token); return { ok: true }; }

  const yayasanOnly = ["addTeacher", "setSessionQuota", "setMonthlySessionQuota", "deductSession", "addBill", "payBill"];
  const guruOnly = ["addTeacherAttendance", "addStudentAttendance", "addReplacement", "addProgress"];
  if (yayasanOnly.indexOf(action) >= 0 && auth.role !== "yayasan") return { ok: false, error: "Aksi ini hanya dapat dilakukan akun Yayasan." };
  if (guruOnly.indexOf(action) >= 0 && auth.role !== "guru") return { ok: false, error: "Aksi ini hanya dapat dilakukan akun Guru." };
  if (action === "getUnitData") {
    if (auth.role === "guru") req.unit = auth.unit; // unit tidak boleh ditentukan browser
    else if (auth.role !== "yayasan") return { ok: false, error: "Akses tidak diizinkan." };
  }
  if (action === "addStudent" || action === "updateStudentStatus" || action === "updateStudent") {
    if (auth.role === "guru") { req.teacherId = auth.id; req.unit = auth.unit; }
    else if (auth.role === "yayasan") { req.teacherId = ""; req.unit = String(req.unit || "").trim(); }
  }
  if (action === "addTeacherAttendance") {
    req.id_guru = auth.id; req.teacher = auth.nama; req.unit = auth.unit;
  }
  if (action === "addStudentAttendance" || action === "addProgress") {
    const student = findStudentRowByNisn(req.nisn);
    if (!student || String(student.unit).trim() !== String(auth.unit).trim()) return { ok: false, error: "Siswa tidak ditemukan pada unit akun Anda." };
    req.name = student.name; req.nama_siswa = student.name; req.className = student.className || req.className;
    req.unit = auth.unit; req.teacher = auth.nama; req.guru_pencatat = auth.nama;
    if (action === "addProgress") req.kelas = student.className || req.kelas;
  }
  if (action === "addReplacement") { req.teacher = auth.nama; req.unit = auth.unit; }
  if (action === "setSessionQuota" || action === "setMonthlySessionQuota" || action === "deductSession") { req.actorId = auth.id; req.actor = auth.nama; }
  if (["getUnitData", "addTeacher", "addStudent", "updateStudentStatus", "updateStudent", "addTeacherAttendance", "addStudentAttendance", "setSessionQuota", "setMonthlySessionQuota", "deductSession", "addBill", "payBill", "addReplacement", "addProgress"].indexOf(action) < 0) {
    return { ok: false, error: "Aksi tidak dikenal atau tidak diizinkan." };
  }

  switch (action) {
    case "getUnitData": return handleGetUnitData(req);
    case "addTeacher": return handleAddTeacher(req);
    case "addStudent": return handleAddStudent(req);
    case "updateStudentStatus": return handleUpdateStudentStatus(req);
    case "updateStudent": return handleUpdateStudent(req);
    case "addTeacherAttendance": return handleInpTeacherAbsen(req);
    case "addStudentAttendance": return handleInpStudentAbsen(req);
    case "setSessionQuota": return handleSetSessionQuota(req); // kompatibilitas data lama
    case "setMonthlySessionQuota": return handleSetMonthlySessionQuota(req);
    case "deductSession": return handleManualDeductSession(req);
    case "addBill": return handleInpBill(req);
    case "payBill": return handleInpPay(req);
    case "addReplacement": return handleInpReplacement(req);
    case "addProgress": return handleInpProgress(req);
    default: return { ok: false, error: "Aksi tidak dikenal di server." };
  }
}

const SESSION_TTL_SECONDS = 21600; // 6 jam
function createSession(user) {
  const token = Utilities.getUuid() + Utilities.getUuid();
  const safeUser = { id: String(user.id), nama: String(user.nama), unit: String(user.unit), role: String(user.role) };
  CacheService.getScriptCache().put("portal_session_" + token, JSON.stringify(safeUser), SESSION_TTL_SECONDS);
  return token;
}
function getAuthenticatedUser(token) {
  token = String(token || "");
  if (token.length < 50 || token.length > 100) return null;
  const raw = CacheService.getScriptCache().get("portal_session_" + token);
  if (!raw) return null;
  try {
    const user = JSON.parse(raw);
    const sheet = SPREADSHEET.getSheetByName("users");
    if (!sheet) return null;
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === user.id && String(rows[i][5]).toLowerCase() === "aktif" && String(rows[i][6]).toLowerCase() === user.role && String(rows[i][2]).trim() === user.unit) {
        return user;
      }
    }
  } catch (e) {}
  return null;
}
function revokeSession(token) {
  token = String(token || "");
  if (token) CacheService.getScriptCache().remove("portal_session_" + token);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ENGINE KEAMANAN PASSWORD ENKRIPSI
function buatSalt() {
  return Utilities.getUuid() + Utilities.getUuid();
}

function hashPassword(password, salt) {
  const secret = "BintangCendikia@2026!SecretKey";
  let hasil = password + salt + secret;
  for (let i = 0; i < 10000; i++) {
    let bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, hasil, Utilities.Charset.UTF_8);
    hasil = Utilities.base64Encode(bytes);
  }
  return hasil;
}

// JALANKAN FUNGSI INI SEKALI DI APPS SCRIPT UNTUK MEMBUAT AKUN LOGIN ADMIN UTAMA YAYASAN
function buatAdminYayasan(passwordBaru) {
  const sheet = SPREADSHEET.getSheetByName("users");
  if (!sheet) return "Tab database 'users' tidak ditemukan.";
  const data = sheet.getDataRange().getValues();
  if (data.length > 1) return "Akun sudah ada. Jangan membuat akun duplikat; ubah password akun yang ada melalui prosedur admin.";
  const password = String(passwordBaru || "");
  if (password.length < 12) return "Berikan password minimal 12 karakter sebagai argumen fungsi.";
  const salt = buatSalt();
  const hash = hashPassword(password, salt);
  sheet.appendRow(["ADMIN-YEA-001", "Yayasan Edu Kreasi Akademi", "Yayasan", hash, salt, "aktif", "yayasan", new Date(), false]);
  return "Akun admin yayasan berhasil dibuat. Simpan password secara aman.";
}


// UTILITAS PEMILIK PROJECT: jalankan melalui editor Apps Script, bukan dari website.
// Untuk memakai: buat wrapper sementara yang memanggil fungsi ini dengan ID dan password baru,
// jalankan wrapper sebagai pemilik, lalu hapus wrapper sementara tersebut.
function resetPasswordForUserManual(userId, newPassword) {
  const id = String(userId || "").trim();
  const password = String(newPassword || "");
  if (!id || password.length < 12) throw new Error("ID wajib diisi dan password baru minimal 12 karakter.");
  const sheet = SPREADSHEET.getSheetByName("users");
  if (!sheet) throw new Error("Tab 'users' tidak ditemukan.");
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === id) {
      const salt = buatSalt();
      sheet.getRange(i + 1, 4).setValue(hashPassword(password, salt));
      sheet.getRange(i + 1, 5).setValue(salt);
      sheet.getRange(i + 1, 8).setValue(new Date());
      return "Password akun " + id + " berhasil diperbarui. Minta pengguna login kembali.";
    }
  }
  throw new Error("ID pengguna tidak ditemukan.");
}

// LOGIKA PEMERIKSAAN LOGIN STAFF / GURU / YAYASAN
function handleLogin(req) {
  const loginId = String(req.id || "").trim();
  const loginCache = CacheService.getScriptCache();
  const attemptKey = "login_attempt_" + Utilities.base64EncodeWebSafe(loginId).slice(0, 40);
  const attempts = Number(loginCache.get(attemptKey) || 0);
  if (attempts >= 8) return { ok: false, error: "Terlalu banyak percobaan login. Coba kembali 15 menit lagi." };
  const sheet = SPREADSHEET.getSheetByName("users");
  if (!sheet) return { ok: false, error: "Tab 'users' tidak ditemukan." };
  
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === req.id) {
      // Verifikasi kecocokan enkripsi password
      const inputHash = hashPassword(req.password, rows[i][4]);
      if (inputHash === rows[i][3]) {
        if(rows[i][5] !== "aktif") return { ok: false, error: "Status akun Anda sedang dinonaktifkan." };
        const user = { id: rows[i][0], nama: rows[i][1], unit: rows[i][2], role: String(rows[i][6] || "").toLowerCase(), wajibGantiPassword: rows[i][8] };
        user.token = createSession(user);
        loginCache.remove(attemptKey);
        return { ok: true, user: user };
      }
    }
  }
  loginCache.put(attemptKey, String(attempts + 1), 900);
  return { ok: false, error: "ID Pengguna atau Password yang Anda masukkan salah." };
}

// HANDLER PENARIKAN DATA UNIT INTEGRASI DATA PANEL
function handleGetUnitData(req) {
  const pUnit = String(req.unit || "").trim();
  const unitStudentNames = {};
  const unitStudentNisn = {};
  if (pUnit !== "Yayasan") {
    const roster = SPREADSHEET.getSheetByName("siswa");
    if (roster) {
      const rosterRows = roster.getDataRange().getValues();
      for (let r = 1; r < rosterRows.length; r++) {
        if (String(rosterRows[r][3] || "").trim() === pUnit) {
          unitStudentNisn[String(rosterRows[r][0] || "").trim()] = true;
          unitStudentNames[String(rosterRows[r][1] || "").trim().toLowerCase()] = true;
        }
      }
    }
  }
  
  let teachers = [];
  try {
    let tData = SPREADSHEET.getSheetByName("users").getDataRange().getValues();
    for(let i=1; i<tData.length; i++){
      if(tData[i][6] === "guru" && (pUnit === "Yayasan" || tData[i][2] === pUnit)) {
        teachers.push({ id: tData[i][0], name: tData[i][1], unit: tData[i][2], status: tData[i][5] });
      }
    }
  } catch(e){}

  let teacherAttendance = [];
  try {
    let agData = SPREADSHEET.getSheetByName("absensi_guru").getDataRange().getValues();
    for(let i=1; i<agData.length; i++){
      if(pUnit === "Yayasan" || agData[i][3] === pUnit) {
        teacherAttendance.push({ date: fmtTgl(agData[i][0]), id_guru: agData[i][1], teacher: agData[i][2], unit: agData[i][3], status: agData[i][4], note: agData[i][5] });
      }
    }
  } catch(e){}

  let studentAttendance = [];
  try {
    let amData = SPREADSHEET.getSheetByName("absensi_siswa").getDataRange().getValues();
    for(let i=1; i<amData.length; i++){
      if(pUnit === "Yayasan" || amData[i][4] === pUnit) {
        studentAttendance.push({ date: fmtTgl(amData[i][0]), name: amData[i][1], nisn: amData[i][2], className: amData[i][3], status: amData[i][5], note: amData[i][6], teacher: amData[i][7] });
      }
    }
  } catch(e){}

  let bills = [];
  try {
    let bData = SPREADSHEET.getSheetByName("spp_kbtk").getDataRange().getValues();
    for(let i=1; i<bData.length; i++){
      if (pUnit !== "Yayasan") {
        if (String(bData[i][0]).trim() !== (/bimba/i.test(pUnit) ? "SPP biMBA" : "SPP KB-TK")) continue;
        const billNisn = String(bData[i][6] || "").trim();
        if (billNisn ? !unitStudentNisn[billNisn] : !unitStudentNames[String(bData[i][1] || "").trim().toLowerCase()]) continue;
      }
      bills.push({ category: bData[i][0], name: bData[i][1], period: normalizePeriod(bData[i][2]), amount: bData[i][3], due: fmtTgl(bData[i][4]), parentPhone: String(bData[i][5] || "").trim(), nisn: String(bData[i][6] || "").trim() });
    }
  } catch(e){}

  let payments = [];
  try {
    let payData = SPREADSHEET.getSheetByName("spp_bimba").getDataRange().getValues();
    for(let i=1; i<payData.length; i++){
      if (pUnit !== "Yayasan") {
        if (String(payData[i][1]).trim() !== (/bimba/i.test(pUnit) ? "SPP biMBA" : "SPP KB-TK")) continue;
        const payNisn = String(payData[i][6] || "").trim();
        if (payNisn ? !unitStudentNisn[payNisn] : !unitStudentNames[String(payData[i][3] || "").trim().toLowerCase()]) continue;
      }
      payments.push({ receipt: payData[i][0], category: payData[i][1], date: fmtTgl(payData[i][2]), name: payData[i][3], period: normalizePeriod(payData[i][4]), amount: payData[i][5], nisn: String(payData[i][6] || "").trim() });
    }
  } catch(e){}

  let replacements = [];
  try {
    let repData = SPREADSHEET.getSheetByName("aktivitas").getDataRange().getValues();
    for(let i=1; i<repData.length; i++){
      if(pUnit === "Yayasan" || repData[i][2] === pUnit) {
        replacements.push({ created: fmtTgl(repData[i][0]), teacher: repData[i][1], unit: repData[i][2], oldDate: fmtTgl(repData[i][3]), newDate: fmtTgl(repData[i][4]), reason: repData[i][5], status: repData[i][6] });
      }
    }
  } catch(e){}

  let progressData = [];
  try {
    let prData = SPREADSHEET.getSheetByName("perkembangan").getDataRange().getValues();
    for(let i=1; i<prData.length; i++){
      if(pUnit === "Yayasan" || prData[i][4] === pUnit) {
        progressData.push({
          id_laporan: prData[i][0], bulan_periode: prData[i][1], nisn: prData[i][2], nama_siswa: prData[i][3],
          unit: prData[i][4], kelas: prData[i][5], nilai_agama_moral: prData[i][6], aspek_kognitif: prData[i][7], 
          aspek_bahasa: prData[i][8], aspek_motorik: prData[i][9], aspek_sosial: prData[i][10], aspek_seni: prData[i][11],
          kegiatan_ekskul: prData[i][12], catatan_guru: prData[i][13], guru_pencatat: prData[i][14]
        });
      }
    }
  } catch(e){}

  // Daftar murid: kolom E menyimpan status (Aktif/Lulus/Keluar).
  // Baris lama yang belum memiliki kolom status dianggap Aktif agar data lama tetap kompatibel.
  let studentsList = [];
  let studentsRegistry = [];
  try {
    const studentSheet = SPREADSHEET.getSheetByName("siswa");
    if (!studentSheet) throw new Error("Tab 'siswa' tidak ditemukan.");
    const sData = studentSheet.getDataRange().getValues();
    for (let i = 1; i < sData.length; i++) {
      if (!sData[i][0]) continue;
      const student = {
        nisn: String(sData[i][0]).trim(),
        name: sData[i][1],
        className: sData[i][2],
        unit: sData[i][3],
        status: String(sData[i][4] || "Aktif").trim()
      };
      if (pUnit.toLocaleLowerCase("id-ID") === "yayasan" || String(student.unit || "").trim().toLocaleLowerCase("id-ID") === pUnit.toLocaleLowerCase("id-ID")) {
        studentsRegistry.push(student);
        if (student.status === "Aktif") studentsList.push(student);
      }
    }
  } catch(e) { throw new Error("Gagal membaca tab 'siswa': " + e.message); }

  // Data paket/pertemuan siswa disimpan terpisah agar struktur tab lama tetap aman.
  let sessions = [];
  try {
    const sessionSheet = getOrCreateSessionSheet();
    const sessionRows = sessionSheet.getDataRange().getValues();
    for (let i = 1; i < sessionRows.length; i++) {
      if (!sessionRows[i][0]) continue;
      const item = {
        nisn: String(sessionRows[i][0]).trim(),
        name: sessionRows[i][1],
        unit: sessionRows[i][2],
        quota: Number(sessionRows[i][3] || 0),
        used: Number(sessionRows[i][4] || 0),
        remaining: Number(sessionRows[i][5] || 0),
        updated: fmtTgl(sessionRows[i][6])
      };
      if (pUnit === "Yayasan" || String(item.unit).trim() === pUnit) sessions.push(item);
    }
  } catch (e) {}

  let monthlySessions = [];
  try {
    const monthlySheet = getOrCreateMonthlySessionSheet();
    const monthlyRows = monthlySheet.getDataRange().getValues();
    for (let i = 1; i < monthlyRows.length; i++) {
      if (!monthlyRows[i][0]) continue;
      const isTeacherView = req.authUser && req.authUser.role === "guru";
      const item = { nisn: String(monthlyRows[i][0]).trim(), name: monthlyRows[i][1], unit: monthlyRows[i][2], period: normalizePeriod(monthlyRows[i][3]), quota: Number(monthlyRows[i][4] || 0), used: Number(monthlyRows[i][5] || 0), remaining: Number(monthlyRows[i][6] || 0), paymentStatus: isTeacherView ? "" : (monthlyRows[i][7] || ""), updated: fmtTgl(monthlyRows[i][8]) };
      if (pUnit === "Yayasan" || String(item.unit).trim() === pUnit) monthlySessions.push(item);
    }
  } catch (e) {}

  const teacherView = req.authUser && req.authUser.role === "guru";
  return { 
    ok: true, 
    teachers: teachers, 
    teacherAttendance: teacherAttendance, 
    studentAttendance: teacherView ? studentAttendance.filter(x => x.teacher === req.authUser.nama) : [], 
    bills: teacherView ? [] : bills, 
    payments: teacherView ? [] : payments, 
    replacements: replacements,
    progressData: progressData,
    studentsList: studentsList,
    studentsRegistry: studentsRegistry,
    sessions: teacherView ? sessions : [],
    monthlySessions: monthlySessions
  };
}

// TAMBAH DATA AKUN GURU BARU (AUTO-INCREMENT ID GURU)
function handleAddTeacher(req) {
  const sheet = SPREADSHEET.getSheetByName("users");
  const rows = sheet.getDataRange().getValues();
  let count = 0;
  for(let i=1; i<rows.length; i++) { 
    if(String(rows[i][0]).startsWith("GURU-")) count++; 
  }
  const nextId = "GURU-" + String(count + 1).padStart(3, '0');
  const salt = buatSalt();
  const hash = hashPassword(req.password, salt);
  sheet.appendRow([nextId, req.nama, req.unit, hash, salt, "aktif", "guru", new Date(), false]);
  return { ok: true, id: nextId, passwordAwal: req.password };
}

function validateTeacherStudentAccess(req) {
  const auth = req && req.authUser;
  if (!auth) return { ok: false, error: "Sesi login tidak valid." };
  if (auth.role === "yayasan") {
    const unit = String(req.unit || "").trim();
    const allowedUnits = ["KB-TK A", "KB-TK B", "biMBA-AIUEO Sukawarna"];
    if (allowedUnits.indexOf(unit) === -1) return { ok: false, error: "Pilih unit pendidikan yang valid." };
    return { ok: true, unit: unit, role: "yayasan" };
  }
  if (auth.role !== "guru") return { ok: false, error: "Akun tidak memiliki hak pengelolaan murid." };
  return { ok: true, unit: String(auth.unit || "").trim(), role: "guru" };
}

// PENDAFTARAN MURID BARU OLEH ADMIN
function handleAddStudent(req) {
  const access = validateTeacherStudentAccess(req);
  if (!access.ok) return access;
  const sheet = SPREADSHEET.getSheetByName("siswa");
  if (!sheet) return { ok: false, error: "Tab 'siswa' tidak ditemukan di Google Sheets." };
  if (!sheet.getRange(1, 5).getValue()) sheet.getRange(1, 5).setValue("status");
  const nisn = String(req.nisn || "").trim();
  const name = String(req.name || "").trim();
  const className = String(req.className || "").trim();
  const unit = access.unit;
  if (!nisn || !name || !className || !unit) return { ok: false, error: "NISN, nama, kelas, dan unit wajib diisi." };
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === nisn) {
      return { ok: false, error: "NISN tersebut sudah terdaftar. Periksa daftar murid atau ubah status murid lama." };
    }
  }
  // Kolom A-E: nisn, nama, kelas, unit, status.
  sheet.appendRow([nisn, name, className, unit, "Aktif"]);
  return { ok: true, msg: "Murid berhasil didaftarkan." };
}

// PERUBAHAN IDENTITAS MURID: Yayasan dapat mengubah data lintas unit; guru hanya pada unit sendiri.
function handleUpdateStudent(req) {
  const access = validateTeacherStudentAccess(req);
  if (!access.ok) return access;
  const nisn = String(req.nisn || "").trim();
  const name = String(req.name || "").trim();
  const className = String(req.className || "").trim();
  if (!nisn || !name || !className) return { ok: false, error: "Nama dan kelas murid wajib diisi." };
  const sheet = SPREADSHEET.getSheetByName("siswa");
  if (!sheet) return { ok: false, error: "Tab 'siswa' tidak ditemukan." };
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === nisn) {
      if (access.role === "guru" && String(rows[i][3]).trim() !== access.unit) return { ok: false, error: "Murid bukan bagian dari unit guru ini." };
      sheet.getRange(i + 1, 2, 1, 2).setValues([[name, className]]);
      return { ok: true, msg: "Data murid berhasil diperbarui." };
    }
  }
  return { ok: false, error: "NISN murid tidak ditemukan." };
}

// PERUBAHAN STATUS MURID: Aktif, Lulus, atau Keluar
function handleUpdateStudentStatus(req) {
  const access = validateTeacherStudentAccess(req);
  if (!access.ok) return access;
  const allowed = ["Aktif", "Lulus", "Keluar"];
  const status = String(req.status || "").trim();
  const nisn = String(req.nisn || "").trim();
  if (allowed.indexOf(status) === -1) return { ok: false, error: "Status murid tidak valid." };
  const sheet = SPREADSHEET.getSheetByName("siswa");
  if (!sheet) return { ok: false, error: "Tab 'siswa' tidak ditemukan di Google Sheets." };
  if (!sheet.getRange(1, 5).getValue()) sheet.getRange(1, 5).setValue("status");
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === nisn) {
      if (String(rows[i][3]).trim().toLocaleLowerCase("id-ID") !== access.unit.toLocaleLowerCase("id-ID")) return { ok: false, error: "Murid bukan bagian dari unit guru ini." };
      sheet.getRange(i + 1, 5).setValue(status);
      return { ok: true, msg: "Status murid diperbarui." };
    }
  }
  return { ok: false, error: "NISN murid tidak ditemukan." };
}

// INPUT ABSENSI MANDIRI GURU
function handleInpTeacherAbsen(req) {
  SPREADSHEET.getSheetByName("absensi_guru").appendRow([new Date(req.date), req.id_guru, req.teacher, req.unit, req.status, req.note]);
  return { ok: true };
}

// INPUT ABSENSI HARIAN MURID
function handleInpStudentAbsen(req) {
  const attendanceSheet = SPREADSHEET.getSheetByName("absensi_siswa");
  if (!attendanceSheet) return { ok: false, error: "Tab 'absensi_siswa' tidak ditemukan." };
  const nisn = String(req.nisn || "").trim();
  const dateText = String(req.date || "").trim();
  if (!nisn || !dateText) return { ok: false, error: "NISN dan tanggal wajib diisi." };
  const attendanceStatus = String(req.status || "").trim();
  const allowedStatuses = ["hadir", "izin", "sakit", "alpa", "alfa"];
  if (allowedStatuses.indexOf(attendanceStatus.toLowerCase()) === -1) {
    return { ok: false, error: "Status kehadiran tidak valid." };
  }

  // Cegah absensi ganda untuk siswa yang sama pada tanggal yang sama.
  const rows = attendanceSheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][2]).trim() === nisn && fmtTgl(rows[i][0]) === dateText) {
      return { ok: false, error: "Absensi siswa ini pada tanggal tersebut sudah tercatat." };
    }
  }

  // Jatah dicari berdasarkan bulan pada tanggal absensi. Tanpa SPP terkonfirmasi
  // dan jatah bulan itu, absensi tidak disimpan agar tidak ada pengurangan yang keliru.
  const period = dateText.slice(0, 7);
  const sessionUpdate = deductMonthlySessionForStudent(
    nisn, req.unit, period,
    "Pengurangan otomatis karena status " + attendanceStatus,
    req.teacher || "Guru"
  );
  if (!sessionUpdate.ok) return { ok: false, error: sessionUpdate.message || "Jatah pertemuan bulan ini belum tersedia." };
  attendanceSheet.appendRow([new Date(req.date), req.name, nisn, req.className, req.unit, req.status, req.note, req.teacher]);
  return { ok: true, sessionUpdate: sessionUpdate };
}

// Jatah pertemuan bulanan: satu baris per siswa per bulan.
function getOrCreateMonthlySessionSheet() {
  let sheet = SPREADSHEET.getSheetByName("jatah_pertemuan_bulanan");
  if (!sheet) {
    sheet = SPREADSHEET.insertSheet("jatah_pertemuan_bulanan");
    sheet.appendRow(["nisn", "nama_siswa", "unit", "periode", "jatah", "terpakai", "sisa", "status_spp", "diperbarui", "petugas"]);
  }
  return sheet;
}
function hasConfirmedSppPayment(nisn, period) {
  const sheet = SPREADSHEET.getSheetByName("spp_bimba");
  if (!sheet || !nisn || !period) return false;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][6] || "").trim() === String(nisn).trim() && normalizePeriod(rows[i][4]) === normalizePeriod(period)) return true;
  }
  return false;
}
function handleSetMonthlySessionQuota(req) {
  if (!isActiveYayasanActor(req)) return { ok: false, error: "Hanya akun yayasan yang dapat mengatur jatah bulanan." };
  const student = findStudentRowByNisn(req.nisn);
  if (!student) return { ok: false, error: "Siswa tidak ditemukan." };
  if (String(student.unit).trim() !== String(req.unit).trim()) return { ok: false, error: "Unit siswa tidak sesuai." };
  const period = normalizePeriod(req.period);
  if (!/^\d{4}-\d{2}$/.test(period)) return { ok: false, error: "Pilih periode bulan yang valid." };
  const quota = Number(req.quota);
  if (!Number.isInteger(quota) || quota < 0) return { ok: false, error: "Jumlah pertemuan harus bilangan bulat minimal 0." };
  if (!hasConfirmedSppPayment(student.nisn, period)) return { ok: false, error: "Pembayaran SPP siswa untuk bulan " + period + " belum tercatat lunas. Catat Lunas terlebih dahulu." };
  const sheet = getOrCreateMonthlySessionSheet();
  const rows = sheet.getDataRange().getValues();
  let rowIndex = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === student.nisn && normalizePeriod(rows[i][3]) === period) { rowIndex = i + 1; break; }
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (rowIndex > 0) {
      const used = Number(sheet.getRange(rowIndex, 6).getValue() || 0);
      if (quota < used) return { ok: false, error: "Jatah tidak boleh lebih kecil daripada pertemuan yang sudah terpakai (" + used + ")." };
      sheet.getRange(rowIndex, 5).setValue(quota);
      sheet.getRange(rowIndex, 7).setValue(quota - used);
      sheet.getRange(rowIndex, 8).setValue("Lunas");
      sheet.getRange(rowIndex, 9).setValue(new Date());
      sheet.getRange(rowIndex, 10).setValue(req.actor || "Yayasan");
    } else {
      sheet.appendRow([student.nisn, student.name, student.unit, period, quota, 0, quota, "Lunas", new Date(), req.actor || "Yayasan"]);
    }
  } finally { lock.releaseLock(); }
  getOrCreateSessionHistorySheet().appendRow([new Date(), student.nisn, student.name, student.unit, "Jatah Bulanan " + period, quota, quota, "SPP terkonfirmasi; jatah bulan ditetapkan", req.actor || "Yayasan"]);
  return { ok: true, message: "Jatah " + quota + " pertemuan untuk " + student.name + " periode " + period + " berhasil diaktifkan." };
}
function deductMonthlySessionForStudent(nisn, unit, period, note, actor) {
  const sheet = getOrCreateMonthlySessionSheet();
  const rows = sheet.getDataRange().getValues();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === String(nisn).trim() &&
          String(rows[i][2]).trim().toLowerCase() === String(unit).trim().toLowerCase() &&
          normalizePeriod(rows[i][3]) === normalizePeriod(period)) {
        const quota = Number(rows[i][4] || 0);
        const used = Number(rows[i][5] || 0);
        const remaining = Number(rows[i][6] || 0);
        if (String(rows[i][7]).toLowerCase() !== "lunas") return { ok: false, message: "SPP bulan " + period + " belum dikonfirmasi lunas." };
        if (remaining <= 0) return { ok: false, message: "Jatah pertemuan bulan " + period + " sudah habis." };
        const nextUsed = used + 1;
        const nextRemaining = Math.max(0, quota - nextUsed);
        sheet.getRange(i + 1, 6).setValue(nextUsed);
        sheet.getRange(i + 1, 7).setValue(nextRemaining);
        sheet.getRange(i + 1, 9).setValue(new Date());
        getOrCreateSessionHistorySheet().appendRow([new Date(), nisn, rows[i][1], unit, "Pengurangan " + period, 1, nextRemaining, note || "", actor || ""]);
        return { ok: true, remaining: nextRemaining, period: period, message: "Sisa pertemuan " + period + ": " + nextRemaining };
      }
    }
    return { ok: false, message: "Jatah pertemuan bulan " + period + " belum diaktifkan admin setelah SPP lunas." };
  } finally { lock.releaseLock(); }
}

// Membuat tab paket pertemuan dan riwayat secara otomatis bila belum tersedia.
function getOrCreateSessionSheet() {
  let sheet = SPREADSHEET.getSheetByName("pertemuan_siswa");
  if (!sheet) {
    sheet = SPREADSHEET.insertSheet("pertemuan_siswa");
    sheet.appendRow(["nisn", "nama_siswa", "unit", "jatah_awal", "terpakai", "sisa", "terakhir_diperbarui"]);
  }
  return sheet;
}

function getOrCreateSessionHistorySheet() {
  let sheet = SPREADSHEET.getSheetByName("riwayat_pertemuan");
  if (!sheet) {
    sheet = SPREADSHEET.insertSheet("riwayat_pertemuan");
    sheet.appendRow(["tanggal", "nisn", "nama_siswa", "unit", "aksi", "jumlah", "sisa_setelah", "keterangan", "petugas"]);
  }
  return sheet;
}

function findStudentRowByNisn(nisn) {
  const sheet = SPREADSHEET.getSheetByName("siswa");
  if (!sheet) return null;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === String(nisn).trim()) {
      return { nisn: String(rows[i][0]).trim(), name: rows[i][1], className: rows[i][2], unit: rows[i][3] };
    }
  }
  return null;
}

function deductSessionForStudent(nisn, unit, note, actor) {
  const sheet = getOrCreateSessionSheet();
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === String(nisn).trim() &&
        String(rows[i][2]).trim().toLowerCase() === String(unit).trim().toLowerCase()) {
      const quota = Number(rows[i][3] || 0);
      const used = Number(rows[i][4] || 0);
      const remaining = Number(rows[i][5] || Math.max(0, quota - used));
      if (remaining <= 0) return { ok: false, message: "Jatah pertemuan sudah habis.", remaining: 0 };
      const nextUsed = used + 1;
      const nextRemaining = Math.max(0, quota - nextUsed);
      sheet.getRange(i + 1, 5).setValue(nextUsed);
      sheet.getRange(i + 1, 6).setValue(nextRemaining);
      sheet.getRange(i + 1, 7).setValue(new Date());
      getOrCreateSessionHistorySheet().appendRow([new Date(), nisn, rows[i][1], unit, "Pengurangan", 1, nextRemaining, note || "", actor || ""]);
      return { ok: true, remaining: nextRemaining, message: "Sisa pertemuan: " + nextRemaining };
    }
  }
  return { ok: false, message: "Paket pertemuan siswa belum diatur.", remaining: null };
}

function isActiveYayasanActor(req) {
  return !!(req && req.authUser && req.authUser.role === "yayasan");
}

function handleSetSessionQuota(req) {
  if (!isActiveYayasanActor(req)) return { ok: false, error: "Hanya akun yayasan aktif yang dapat mengatur jatah pertemuan." };
  const student = findStudentRowByNisn(req.nisn);
  if (!student) return { ok: false, error: "Siswa tidak ditemukan." };
  if (String(student.unit).trim() !== String(req.unit).trim()) return { ok: false, error: "Unit siswa tidak sesuai." };
  const quota = Number(req.quota);
  if (!Number.isInteger(quota) || quota < 0) return { ok: false, error: "Jatah pertemuan harus berupa bilangan bulat minimal 0." };

  const sheet = getOrCreateSessionSheet();
  const rows = sheet.getDataRange().getValues();
  let rowIndex = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === student.nisn && String(rows[i][2]).trim() === String(student.unit).trim()) {
      rowIndex = i + 1;
      break;
    }
  }
  const values = [student.nisn, student.name, student.unit, quota, 0, quota, new Date()];
  if (rowIndex > 0) sheet.getRange(rowIndex, 1, 1, 7).setValues([values]);
  else sheet.appendRow(values);
  getOrCreateSessionHistorySheet().appendRow([new Date(), student.nisn, student.name, student.unit, "Atur Jatah", quota, quota, "Jatah pertemuan diatur ulang", req.actor || "Admin"]);
  return { ok: true, message: "Jatah pertemuan berhasil disimpan." };
}

function handleManualDeductSession(req) {
  if (!isActiveYayasanActor(req)) return { ok: false, error: "Hanya akun yayasan aktif yang dapat mengurangi pertemuan secara manual." };
  const student = findStudentRowByNisn(req.nisn);
  if (!student) return { ok: false, error: "Siswa tidak ditemukan." };
  if (String(student.unit).trim() !== String(req.unit).trim()) return { ok: false, error: "Unit siswa tidak sesuai." };

  // Pengurangan manual mengikuti jatah BULAN BERJALAN, bukan paket legacy tahunan.
  const period = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM");
  const result = deductMonthlySessionForStudent(
    student.nisn,
    student.unit,
    period,
    req.note || "Pengurangan manual oleh Yayasan",
    req.actor || "Yayasan"
  );
  if (!result.ok) return { ok: false, error: result.message, remaining: result.remaining };
  return { ok: true, message: result.message, remaining: result.remaining, period: period };
}

// TERBITKAN TAGIHAN SPP BARU
function handleInpBill(req) {
  const sheet = SPREADSHEET.getSheetByName("spp_kbtk");
  if (!sheet) return { ok: false, error: "Tab 'spp_kbtk' tidak ditemukan." };
  if (!sheet.getRange(1, 7).getValue()) sheet.getRange(1, 7).setValue("nisn");
  sheet.appendRow([req.category, req.name, req.period, req.amount, new Date(req.due), String(req.parentPhone || "").trim(), String(req.nisn || "").trim()]);
  return { ok: true };
}

// CATAT PELUNASAN SPP (PENERBITAN KWITANSI OTOMATIS)
function handleInpPay(req) {
  const kwId = "KWTI-" + Date.now();
  const paymentSheet = SPREADSHEET.getSheetByName("spp_bimba");
  if (!paymentSheet) return { ok: false, error: "Tab 'spp_bimba' tidak ditemukan." };
  if (!paymentSheet.getRange(1, 7).getValue()) paymentSheet.getRange(1, 7).setValue("nisn");
  paymentSheet.appendRow([kwId, req.category, new Date(req.date), req.name, req.period, req.amount, String(req.nisn || "").trim()]);
  return { ok: true };
}

// FORM PENGAJUAN SURAT PENGGANTIAN HARI GURU
function handleInpReplacement(req) {
  SPREADSHEET.getSheetByName("aktivitas").appendRow([new Date(), req.teacher, req.unit, new Date(req.oldDate), new Date(req.newDate), req.reason, "Menunggu Persetujuan"]);
  return { ok: true };
}

// INPUT ARSIP PERKEMBANGAN BULANAN SISWA OLEH GURU
function handleInpProgress(req) {
  SPREADSHEET.getSheetByName("perkembangan").appendRow([
    "REP-" + Date.now(), req.bulan_periode, req.nisn, req.nama_siswa, req.unit, req.kelas, 

req.nilai_agama_moral, req.aspek_kognitif, req.aspek_bahasa, req.aspek_motorik,
req.aspek_sosial, req.aspek_seni, req.kegiatan_ekskul, req.catatan_guru, req.guru_pencatat
]);
return { ok: true, msg: "Laporan perkembangan bulanan untuk " + req.nama_siswa + " berhasil disimpan!" };
}
// PORTAL ORANG TUA: mencari laporan perkembangan berdasarkan NISN.
// Catatan privasi: NISN saja bukan autentikasi kuat. Endpoint ini hanya mengembalikan
// laporan perkembangan (tidak mengembalikan tagihan/pembayaran). Untuk data privat,
// tambahkan PIN orang tua yang dibagikan sekolah atau verifikasi kedua sebelum publikasi.
function handleGetProgressByNisn(req) {
  try {
    const nisn = String(req.nisn || "").trim();
    if (!/^\d{10}$/.test(nisn)) return { ok: false, error: "NISN harus terdiri dari 10 angka." };
    const cache = CacheService.getScriptCache();
    const key = "parent_report_attempt_" + nisn;
    const attempts = Number(cache.get(key) || 0);
    if (attempts >= 8) return { ok: false, error: "Terlalu banyak percobaan untuk NISN ini. Coba kembali 15 menit lagi." };
    const studentSheet = SPREADSHEET.getSheetByName("siswa");
    if (!studentSheet) return { ok: false, error: "Tab database 'siswa' tidak ditemukan." };
    const rows = studentSheet.getDataRange().getValues();
    let student = null;
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][0] || "").trim() === nisn) {
        student = { nisn, name: String(rows[i][1] || "").trim(), unit: String(rows[i][3] || "").trim(), status: String(rows[i][4] || "Aktif").trim() };
        break;
      }
    }
    if (!student || student.status.toLowerCase() !== "aktif") {
      cache.put(key, String(attempts + 1), 900);
      return { ok: false, error: "Data siswa aktif tidak ditemukan. Periksa kembali NISN atau hubungi admin sekolah." };
    }
    const progressList = [];
    const sheet = SPREADSHEET.getSheetByName("perkembangan");
    if (sheet) {
      const data = sheet.getDataRange().getValues();
      for (let i = 1; i < data.length; i++) {
        if (String(data[i][2] || "").trim() === nisn) {
          progressList.push({
            bulan_periode: normalizePeriod(data[i][1]), nama_siswa: data[i][3], unit: data[i][4], kelas: data[i][5],
            nilai_agama_moral: data[i][6], aspek_kognitif: data[i][7], aspek_bahasa: data[i][8],
            aspek_motorik: data[i][9], aspek_sosial: data[i][10], aspek_seni: data[i][11],
            kegiatan_ekskul: data[i][12], catatan_guru: data[i][13], guru_pencatat: data[i][14]
          });
        }
      }
    }
    cache.remove(key);
    progressList.sort((a,b) => String(b.bulan_periode).localeCompare(String(a.bulan_periode)));
    return { ok: true, student: { nisn: student.nisn, name: student.name, unit: student.unit }, progressList };
  } catch (err) {
    return { ok: false, error: "Gagal memproses pencarian laporan: " + err.message };
  }
}
// Menyamakan periode dari Google Sheets, baik berupa teks "2026-12"
 // maupun nilai tanggal, menjadi format yyyy-MM.
function normalizePeriod(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM");
  }
  const s = String(value == null ? "" : value).trim();
  const m = s.match(/^(\d{4})[-/](\d{1,2})/);
  return m ? m[1] + "-" + String(m[2]).padStart(2, "0") : s;
}

// UTILITAS FORMAT TANGGAL AMAN DATABASE
function fmtTgl(val) {
if(!val) return "-";
try {
let d = new Date(val);
if(isNaN(d.getTime())) return String(val);
return d.toISOString().slice(0, 10);
} catch(e) { return String(val); }
}

// PEMERIKSAAN KONEKSI: jalankan manual dari editor Apps Script.
// Fungsi ini hanya membaca nama tab dan header; tidak mengubah atau menghapus data.
function cekKoneksiDatabase() {
  const required = [
    "users", "riwayat_pertemuan", "pertemuan_siswa", "absensi_guru",
    "absensi_siswa", "spp_kbtk", "spp_bimba", "aktivitas",
    "perkembangan", "siswa"
  ];
  const existing = SPREADSHEET.getSheets().map(sh => sh.getName());
  const missing = required.filter(name => existing.indexOf(name) === -1);
  const monthlyExists = existing.indexOf("jatah_pertemuan_bulanan") !== -1;
  const result = {
    ok: missing.length === 0,
    spreadsheetName: SPREADSHEET.getName(),
    existingTabs: existing,
    missingRequiredTabs: missing,
    monthlyQuotaTab: monthlyExists ? "sudah ada" : "belum ada; akan dibuat otomatis saat fitur jatah bulanan digunakan"
  };
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}
