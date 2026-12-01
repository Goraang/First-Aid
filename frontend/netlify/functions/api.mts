import type { Config, Context } from "@netlify/functions";
import crypto from "node:crypto";

const GEMINI_MODEL = "gemini-2.5-flash";

interface UserRecord {
  name: string;
  email: string;
  password: string;
  created_at: string;
  scans: { pharmacy: number; dermatology: number };
  dob: string;
  gender: string;
  phone: string;
  blood_type: string;
  medical_history: string;
  allergies: string;
}

const usersDb: Record<string, UserRecord> = {
  "admin@example.com": {
    name: "Admin User",
    email: "admin@example.com",
    password: "password123",
    created_at: new Date().toISOString(),
    scans: { pharmacy: 0, dermatology: 0 },
    dob: "",
    gender: "",
    phone: "",
    blood_type: "O+",
    medical_history: "",
    allergies: "",
  },
  "test@example.com": {
    name: "Test User",
    email: "test@example.com",
    password: "TestPassword123",
    created_at: new Date().toISOString(),
    scans: { pharmacy: 0, dermatology: 0 },
    dob: "",
    gender: "",
    phone: "",
    blood_type: "O+",
    medical_history: "",
    allergies: "",
  },
};

function getJwtSecret(): string {
  return (
    Netlify.env.get("JWT_SECRET_KEY") ||
    "firstaid-super-secret-jwt-key-2026-change-in-production"
  );
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): string {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  return Buffer.from(
    input.replace(/-/g, "+").replace(/_/g, "/") + pad,
    "base64"
  ).toString("utf-8");
}

function signJwt(payload: Record<string, unknown>): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = base64UrlEncode(
    JSON.stringify({ ...payload, iat: now, exp: now + 7 * 86400 })
  );
  const sig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(`${header}.${fullPayload}`)
    .digest();
  return `${header}.${fullPayload}.${base64UrlEncode(sig)}`;
}

function verifyJwt(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;
    const expectedSig = base64UrlEncode(
      crypto
        .createHmac("sha256", getJwtSecret())
        .update(`${header}.${payload}`)
        .digest()
    );
    if (signature !== expectedSig) return null;
    const parsed = JSON.parse(base64UrlDecode(payload));
    if (parsed.exp && Math.floor(Date.now() / 1000) > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getAuthUser(req: Request): { email: string; name?: string } | null {
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const payload = verifyJwt(auth.slice(7).trim());
  if (!payload || typeof payload.sub !== "string") return null;
  return {
    email: payload.sub,
    name: typeof payload.name === "string" ? payload.name : undefined,
  };
}

async function callGemini(
  parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  >
): Promise<unknown> {
  const apiKey = Netlify.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured in Netlify environment variables."
    );
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType: "application/json",
        },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error("Empty response from Gemini API");
  }
  return JSON.parse(rawText.trim());
}

async function fileToInlineData(file: File) {
  const buffer = Buffer.from(await file.arrayBuffer());
  return {
    inlineData: {
      mimeType: file.type || "image/jpeg",
      data: buffer.toString("base64"),
    },
  };
}

export default async (req: Request, _context: Context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method.toUpperCase();

  try {
    // Health check
    if (path === "/api/health" && method === "GET") {
      return Response.json({
        status: "ok",
        message: "FirstAid API is running on Netlify Functions",
        version: "2.0",
        gemini_configured: Boolean(Netlify.env.get("GEMINI_API_KEY")),
      });
    }

    // ── AUTH ROUTES ──────────────────────────────────────────────
    if (path === "/api/auth/login" && method === "POST") {
      const body = (await req.json().catch(() => ({}))) as {
        email?: string;
        password?: string;
      };
      const email = (body.email || "").trim().toLowerCase();
      const password = (body.password || "").trim();

      if (!email || !password) {
        return Response.json(
          { error: "Email and password are required" },
          { status: 400 }
        );
      }

      const user = usersDb[email];
      if (!user || user.password !== password) {
        return Response.json(
          { error: "Invalid email or password" },
          { status: 401 }
        );
      }

      const token = signJwt({ sub: user.email, name: user.name });
      return Response.json({
        success: true,
        token,
        user: { name: user.name, email: user.email },
      });
    }

    if (path === "/api/auth/register" && method === "POST") {
      const body = (await req.json().catch(() => ({}))) as {
        name?: string;
        email?: string;
        password?: string;
      };
      const name = (body.name || "").trim();
      const email = (body.email || "").trim().toLowerCase();
      const password = (body.password || "").trim();

      if (!name || !email || !password) {
        return Response.json(
          { error: "Name, email, and password are required" },
          { status: 400 }
        );
      }
      if (password.length < 6) {
        return Response.json(
          { error: "Password must be at least 6 characters" },
          { status: 400 }
        );
      }
      if (usersDb[email]) {
        return Response.json(
          { error: "Email already registered" },
          { status: 409 }
        );
      }

      usersDb[email] = {
        name,
        email,
        password,
        created_at: new Date().toISOString(),
        scans: { pharmacy: 0, dermatology: 0 },
        dob: "",
        gender: "",
        phone: "",
        blood_type: "O+",
        medical_history: "",
        allergies: "",
      };

      const token = signJwt({ sub: email, name });
      return Response.json(
        {
          success: true,
          token,
          user: { name, email },
        },
        { status: 201 }
      );
    }

    if (path === "/api/auth/me" && method === "GET") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const user = usersDb[authUser.email] || {
        name: authUser.name || authUser.email.split("@")[0],
        email: authUser.email,
        created_at: new Date().toISOString(),
        scans: { pharmacy: 0, dermatology: 0 },
        dob: "",
        gender: "",
        phone: "",
        blood_type: "O+",
        medical_history: "",
        allergies: "",
      };
      return Response.json({
        success: true,
        user: {
          name: user.name,
          email: user.email,
          dob: user.dob,
          gender: user.gender,
          phone: user.phone,
          blood_type: user.blood_type,
          medical_history: user.medical_history,
          allergies: user.allergies,
          scans: user.scans,
          created_at: user.created_at,
        },
      });
    }

    if (path === "/api/auth/profile" && method === "PUT") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const body = (await req.json().catch(() => ({}))) as Partial<UserRecord>;
      const existing = usersDb[authUser.email] || {
        name: authUser.name || authUser.email.split("@")[0],
        email: authUser.email,
        password: "",
        created_at: new Date().toISOString(),
        scans: { pharmacy: 0, dermatology: 0 },
        dob: "",
        gender: "",
        phone: "",
        blood_type: "O+",
        medical_history: "",
        allergies: "",
      };
      usersDb[authUser.email] = {
        ...existing,
        name: body.name ?? existing.name,
        dob: body.dob ?? existing.dob,
        gender: body.gender ?? existing.gender,
        phone: body.phone ?? existing.phone,
        blood_type: body.blood_type ?? existing.blood_type,
        medical_history: body.medical_history ?? existing.medical_history,
        allergies: body.allergies ?? existing.allergies,
      };
      const updated = usersDb[authUser.email];
      return Response.json({
        success: true,
        user: {
          name: updated.name,
          email: updated.email,
          dob: updated.dob,
          gender: updated.gender,
          phone: updated.phone,
          blood_type: updated.blood_type,
          medical_history: updated.medical_history,
          allergies: updated.allergies,
        },
      });
    }

    // ── PHARMACY ROUTES ──────────────────────────────────────────
    if (path === "/api/pharmacy/scan" && method === "POST") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }

      const formData = await req.formData();
      const image = formData.get("image");
      if (!(image instanceof File)) {
        return Response.json(
          { error: "No image provided. Please upload an image file." },
          { status: 400 }
        );
      }

      const imagePart = await fileToInlineData(image);
      const prompt = `
You are an expert pharmaceutical AI. Analyze this medicine image carefully.
Identify the brand name, active ingredients (salts/composition), dosage strength, category/type, manufacturer if visible, uses, dosage instructions, side effects, warnings, and safe alternatives with the same active salts.

Return ONLY a valid JSON object matching this schema:
{
  "name": "Brand/Trade Name",
  "generic_name": "Generic Name",
  "salt_composition": "Active Salt Composition with strength, e.g., Paracetamol 500mg",
  "dosage_form": "Tablet / Syrup / Cream / Capsule / etc.",
  "strength": "e.g., 500mg",
  "manufacturer": "Manufacturer name or Unknown",
  "category": "Analgesic / Antibiotic / Antihistamine / etc.",
  "usage": "Primary medical usage and conditions treated",
  "dosage": "Standard adult dosage and usage directions",
  "side_effects": ["Side effect 1", "Side effect 2", "Side effect 3"],
  "warnings": ["Warning 1", "Warning 2"],
  "contraindications": ["Contraindication 1", "Contraindication 2"],
  "price_inr": "Estimated price range in INR (e.g. ₹30 - ₹50)",
  "confidence": 0.95,
  "alternatives": [
    {
      "name": "Alternative Brand 1",
      "generic_name": "Generic Name",
      "salt_composition": "Salt",
      "price_inr": "₹30",
      "manufacturer": "Brand Manufacturer"
    }
  ]
}`;

      const geminiResult = (await callGemini([
        imagePart,
        { text: prompt },
      ])) as Record<string, unknown>;

      const medicine = {
        id: `gemini_${Date.now()}`,
        name: geminiResult.name,
        generic_name: geminiResult.generic_name,
        salt_composition: geminiResult.salt_composition,
        type: geminiResult.dosage_form || "Tablet",
        usage: geminiResult.usage || "",
        dosage: geminiResult.dosage || "",
        side_effects: geminiResult.side_effects || [],
        warnings: geminiResult.warnings || [],
        price_inr: geminiResult.price_inr || "N/A",
        confidence: geminiResult.confidence || 0.95,
        match_method: "gemini_multimodal_vision",
      };

      return Response.json({
        success: true,
        medicine,
        confidence: medicine.confidence,
        ocr_confidence: 0.95,
        extracted_text: `${geminiResult.name || ""} - ${geminiResult.salt_composition || ""}`,
        detected_salt: geminiResult.salt_composition,
        detected_name: geminiResult.name,
        detected_strength: geminiResult.strength,
        match_method: "gemini_multimodal_vision",
        similar_medicines: geminiResult.alternatives || [],
      });
    }

    if (path === "/api/pharmacy/search" && method === "GET") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) {
        return Response.json(
          { error: "Query must be at least 2 characters" },
          { status: 400 }
        );
      }

      const prompt = `
Search or describe medicines matching the user query: "${q}".
Return a JSON object with a "results" array of up to 5 matching medicines:
{
  "results": [
    {
      "id": "med_slug",
      "name": "Brand Name",
      "generic_name": "Generic Name",
      "salt_composition": "Active Salt(s)",
      "category": "Category",
      "type": "Tablet / Syrup / etc.",
      "usage": "Indications",
      "dosage": "Standard Dosage",
      "side_effects": ["Side effect 1", "Side effect 2"],
      "warnings": ["Warning 1"],
      "price_inr": "₹XX - ₹YY",
      "confidence": 0.95
    }
  ]
}`;
      const geminiResult = (await callGemini([{ text: prompt }])) as {
        results?: unknown[];
      };
      return Response.json({
        success: true,
        results: geminiResult.results || [],
      });
    }

    if (path === "/api/pharmacy/check-interactions" && method === "POST") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const body = (await req.json().catch(() => ({}))) as {
        medicine_ids?: string[];
      };
      const meds = body.medicine_ids || [];
      if (meds.length < 2) {
        return Response.json({ success: true, interactions: [] });
      }

      const prompt = `
Check potential drug-drug interactions between these medicines: ${JSON.stringify(meds)}.
Return ONLY a valid JSON object:
{
  "interactions": [
    {
      "severity": "Moderate / Major / Minor",
      "drugs": ["Drug A", "Drug B"],
      "description": "Explanation of the interaction",
      "recommendation": "Clinical advice"
    }
  ]
}`;
      const geminiResult = (await callGemini([{ text: prompt }])) as {
        interactions?: unknown[];
      };
      return Response.json({
        success: true,
        interactions: geminiResult.interactions || [],
      });
    }

    if (path === "/api/pharmacy/stats" && method === "GET") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      return Response.json({ success: true, total_scans: 0 });
    }

    if (path === "/api/pharmacy/medicines" && method === "GET") {
      return Response.json({ success: true, medicines: [] });
    }

    // ── DERMATOLOGY ROUTES ───────────────────────────────────────
    if (path === "/api/dermatology/analyze" && method === "POST") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }

      const formData = await req.formData();
      const image = formData.get("image");
      const bodyPart = String(formData.get("body_part") || "unknown");
      const symptomText = String(
        formData.get("symptom_text") || formData.get("symptoms") || ""
      ).trim();

      if (!(image instanceof File) && !symptomText) {
        return Response.json(
          { error: "Please provide an image and/or symptom description" },
          { status: 400 }
        );
      }

      const prompt = `
You are an expert dermatological AI clinical assistant.
User details:
- Body part: ${bodyPart}
- Symptoms described: ${symptomText || "No symptoms described"}

Analyze the skin condition based on the image (if provided) and reported symptoms.
Return ONLY a valid JSON object with this exact structure:
{
  "disease": {
    "name": "Primary suspected skin disease / condition",
    "scientific_name": "Medical/Latin terminology",
    "category": "Fungal / Bacterial / Viral / Inflammatory / Allergic / Parasitic",
    "severity": "Mild / Moderate / Severe",
    "urgency": "Routine / Consult Doctor Soon / Immediate Emergency",
    "description": "Comprehensive explanation of the condition",
    "causes": ["Cause 1", "Cause 2"],
    "symptoms": ["Symptom 1", "Symptom 2"],
    "risk_factors": ["Risk 1", "Risk 2"],
    "prevention": ["Prevention tip 1", "Prevention tip 2"]
  },
  "confidence": 0.92,
  "top_alternatives": [
    {
      "name": "Differential Diagnosis 1",
      "confidence": 0.65,
      "description": "Why this is also possible"
    }
  ],
  "recommended_medicines": [
    {
      "name": "Medicine Name",
      "generic_name": "Generic Name",
      "salt_composition": "Active Salt",
      "type": "Topical Cream / Oral Tablet",
      "usage": "How and when to apply/take",
      "dosage": "Application frequency",
      "side_effects": ["Mild stinging"],
      "warnings": ["For external use only"],
      "price_inr": "₹80 - ₹150",
      "recommendation_reason": "First-line treatment"
    }
  ],
  "alternative_medicines": [],
  "treatments": [
    { "step": 1, "title": "Clean and Dry", "description": "Wash gently and pat dry" }
  ],
  "lifestyle_tips": ["Keep the affected area clean and dry"],
  "when_to_see_doctor": ["Condition worsens or does not improve after 7 days"]
}`;

      const parts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];
      if (image instanceof File) {
        parts.push(await fileToInlineData(image));
      }
      parts.push({ text: prompt });

      const geminiResult = (await callGemini(parts)) as Record<string, unknown>;
      return Response.json({
        success: true,
        ...geminiResult,
        body_part: bodyPart,
        analysis_timestamp: new Date().toISOString(),
      });
    }

    if (path === "/api/dermatology/stats" && method === "GET") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      return Response.json({ success: true, total_analyses: 0 });
    }

    if (path === "/api/dermatology/conditions" && method === "GET") {
      return Response.json({ success: true, conditions: [] });
    }

    // ── MEDICAL ROUTES ───────────────────────────────────────────
    if (path === "/api/medical/analyze-symptoms" && method === "POST") {
      const authUser = getAuthUser(req);
      if (!authUser) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const body = (await req.json().catch(() => ({}))) as {
        symptoms?: string;
        body_part?: string;
        category?: string;
      };
      const symptoms = (body.symptoms || "").trim();
      if (symptoms.length < 3) {
        return Response.json(
          { error: "Please provide a more detailed symptom description" },
          { status: 400 }
        );
      }

      const prompt = `
You are an expert clinical triage AI.
User reports:
- Symptoms: ${symptoms}
- Body part / region: ${body.body_part || "unknown"}
- Category: ${body.category || "General"}

Return ONLY a valid JSON object matching this schema:
{
  "top_match": {
    "name": "Most likely primary condition",
    "confidence": 0.88,
    "severity": "Mild / Moderate / Severe / Critical",
    "description": "Clinical overview",
    "common_causes": ["Cause 1", "Cause 2"],
    "typical_duration": "3-7 days"
  },
  "differential_diagnoses": [
    {
      "name": "Differential 1",
      "confidence": 0.60,
      "distinguishing_factor": "Key distinguishing symptom"
    }
  ],
  "emergency": false,
  "emergency_warning": null,
  "urgency_level": "Home care / Consult GP / Urgent Care / Emergency Room",
  "first_aid_steps": ["Step 1", "Step 2"],
  "recommended_otc_medications": [
    {
      "name": "Medication Name",
      "salt": "Active ingredient",
      "purpose": "What symptom it relieves",
      "dosage": "Standard OTC dosage",
      "warnings": "Important warning"
    }
  ],
  "red_flags": ["High fever", "Difficulty breathing"],
  "disclaimer": "Informational and educational purposes only; not a substitute for professional medical advice."
}`;
      const geminiResult = (await callGemini([{ text: prompt }])) as Record<
        string,
        unknown
      >;
      return Response.json({
        success: true,
        ...geminiResult,
      });
    }

    return Response.json({ error: "API endpoint not found" }, { status: 404 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return Response.json({ error: message }, { status: 500 });
  }
};

export const config: Config = {
  path: "/api/*",
};
