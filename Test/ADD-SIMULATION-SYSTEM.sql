-- ============================================================
-- ADD-SIMULATION-SYSTEM.sql
-- Run in the Supabase SQL Editor for project zlvnxvrzotamhpezqedr.
--
-- Admin-only Clinical Simulation module (simulation.html).
-- Stores every scenario, hidden result, correct answer and explanation on the server and only
-- releases them through get_simulation_scenario(), which refuses anyone who is not an administrator
-- (is_arnoma_admin()). Students and anonymous visitors cannot read the table or call the function.
--
-- CONTENT SOURCE: every clinical statement below comes from the administrator's own notes (each item carries
-- a "src" list). Anything the notes do not cover is listed under "gaps" for administrator review instead of
-- being invented. To add a condition later, INSERT another row (same JSON shape) — no code change is needed.
-- ============================================================

CREATE TABLE IF NOT EXISTS simulation_conditions (
  id           TEXT         PRIMARY KEY,
  title        TEXT         NOT NULL,
  organ_system TEXT,
  is_active    BOOLEAN      NOT NULL DEFAULT TRUE,
  content      JSONB        NOT NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

ALTER TABLE simulation_conditions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON simulation_conditions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON simulation_conditions TO authenticated;

DROP POLICY IF EXISTS simulation_conditions_admin ON simulation_conditions;
CREATE POLICY simulation_conditions_admin ON simulation_conditions FOR ALL TO authenticated
  USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()));

-- Returns one scenario: the condition content plus ONE patient variant (picked at random on the server,
-- optionally excluding the previous one so "Generate a different scenario" always differs).
CREATE OR REPLACE FUNCTION get_simulation_scenario(
  p_condition TEXT DEFAULT 'cardiac-tamponade',
  p_variant   TEXT DEFAULT NULL,
  p_exclude   TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  c JSONB;
  v JSONB;
BEGIN
  IF NOT (SELECT is_arnoma_admin()) THEN
    RAISE EXCEPTION 'Administrators only' USING ERRCODE = '42501';
  END IF;

  SELECT content INTO c FROM simulation_conditions WHERE id = p_condition AND is_active;
  IF c IS NULL THEN
    RAISE EXCEPTION 'Unknown simulation condition' USING ERRCODE = 'P0002';
  END IF;

  SELECT e INTO v
  FROM jsonb_array_elements(c -> 'variants') AS e
  WHERE (p_variant IS NULL OR e ->> 'id' = p_variant)
    AND (p_variant IS NOT NULL OR p_exclude IS NULL OR e ->> 'id' <> p_exclude)
  ORDER BY random()
  LIMIT 1;

  IF v IS NULL THEN
    v := c -> 'variants' -> 0;
  END IF;

  RETURN (c - 'variants') || jsonb_build_object('variant', v);
END;
$fn$;

REVOKE ALL ON FUNCTION get_simulation_scenario(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION get_simulation_scenario(TEXT, TEXT, TEXT) TO authenticated;

-- Cardiac tamponade (the only condition for the initial release)
INSERT INTO simulation_conditions (id, title, organ_system, is_active, content)
VALUES ('cardiac-tamponade', 'Cardiac Tamponade', 'Cardiovascular', TRUE, $sim${
 "id": "cardiac-tamponade",
 "title": "Cardiac Tamponade",
 "system": "Cardiovascular",
 "sources": {
  "T": "Notes › Cardiovascular System › Cardiac-Tamponade",
  "TP": "Cardiac Tamponade.pdf (Hrach Vardanyan, p. 89)",
  "VS": "Notes › Cardiovascular System › Vital-Signs",
  "BM": "Notes › Cardiovascular System › Cardiac-Biomarkers",
  "PC": "Notes › Cardiovascular System › Pericarditis",
  "SH": "Notes › Cardiovascular System › Shock-Management",
  "MI": "Notes › Cardiovascular System › Heart-Attack-Heart-Failure-Cardiac-Arrest",
  "CPR": "Notes › Cardiovascular System › CPR",
  "CM": "Notes › Cardiovascular System › Cardiovascular-Medications",
  "PE": "Notes › Respiratory System › Pulmonary-Embolism",
  "PX": "Notes › Respiratory System › Hemothorax-and-Pneumothorax",
  "AL": "Notes › Procedures › Arterial-Line-Hemodynamic-Monitoring",
  "CC": "Notes › Procedures › Cardiac-Catheterization-Coronary-Angiography",
  "IV": "Notes › Fluids, Electrolytes & Nutrition › IV-Fluids-and-Medications",
  "DL": "Notes › Fundamentals › Delegation",
  "SC": "Notes › Fundamentals › Scope of Practice",
  "MS": "Notes › Fundamentals › Maslow's Hierarchy",
  "NG": "Notes › NCLEX Prep › NGN & Clinical Judgment",
  "SB": "Notes › Fundamentals › SBAR",
  "CO": "Notes › Fundamentals › Informed Consent",
  "CS": "Notes › NCLEX Cheat Sheet (Part 2)",
  "ES": "Notes › MedSurg › Emergency-Shock-Surgical-Meds",
  "FW": "Framework principle (ABC/CAB, Maslow, ADPIE, NCJMM, delegation) — applied by administrator instruction"
 },
 "stages": [
  {
   "key": "stable",
   "label": "Stable",
   "color": "green"
  },
  {
   "key": "monitor",
   "label": "Requires monitoring",
   "color": "yellow"
  },
  {
   "key": "deteriorating",
   "label": "Deteriorating",
   "color": "orange"
  },
  {
   "key": "critical",
   "label": "Critical",
   "color": "red"
  },
  {
   "key": "arrest",
   "label": "Cardiac arrest",
   "color": "darkred"
  },
  {
   "key": "dead",
   "label": "Deceased",
   "color": "gray"
  }
 ],
 "monitor": {
  "bp": {
   "label": "Blood pressure / pulse pressure",
   "ref": "Normal <120/<80 mmHg · Hypotension <90/60 · MAP ≥65 = minimum goal in shock",
   "src": [
    "VS",
    "T"
   ],
   "stages": {
    "0": {
     "text": "112/76 mmHg · cardiac output improving"
    },
    "1": {
     "text": "84/64 mmHg · hypotension, narrow pulse pressure",
     "flag": "Abnormal"
    },
    "2": {
     "text": "76/58 mmHg · hypotension continuing",
     "flag": "Abnormal"
    },
    "3": {
     "text": "64/50 mmHg · severe hypotension (MAP 55)",
     "flag": "Critical"
    },
    "4": {
     "text": "No pulse — pulseless electrical activity (PEA)",
     "flag": "Critical"
    },
    "5": {
     "text": "No blood pressure",
     "flag": "Critical"
    }
   }
  },
  "hr": {
   "label": "Heart rate",
   "ref": "Normal 60–100 bpm · Tachycardia >100 bpm",
   "src": [
    "VS",
    "T"
   ],
   "stages": {
    "0": {
     "text": "88 bpm · improving"
    },
    "1": {
     "text": "112 bpm · tachycardia",
     "flag": "Elevated"
    },
    "2": {
     "text": "124 bpm · tachycardia",
     "flag": "Elevated"
    },
    "3": {
     "text": "138 bpm · tachycardia",
     "flag": "Critical"
    },
    "4": {
     "text": "PEA — electrical activity but no pulse",
     "flag": "Critical"
    },
    "5": {
     "text": "No heartbeat",
     "flag": "Critical"
    }
   }
  },
  "ecg": {
   "label": "ECG rhythm",
   "ref": "Tamponade: sinus tachycardia, low-voltage QRS, electrical alternans (one QRS up, next QRS down)",
   "src": [
    "T",
    "TP"
   ],
   "stages": {
    "0": {
     "text": "Sinus rhythm · voltage and alternans resolving"
    },
    "1": {
     "text": "Sinus tachycardia · low-voltage QRS, electrical alternans",
     "flag": "Abnormal"
    },
    "2": {
     "text": "Sinus tachycardia · low-voltage QRS, electrical alternans",
     "flag": "Abnormal"
    },
    "3": {
     "text": "Sinus tachycardia · low-voltage QRS, electrical alternans",
     "flag": "Critical"
    },
    "4": {
     "text": "PEA (non-shockable rhythm)",
     "flag": "Critical"
    },
    "5": {
     "text": "Asystole (flat line)",
     "flag": "Critical"
    }
   }
  },
  "resp": {
   "label": "Respiratory status",
   "ref": "Normal RR 12–20/min · monitor shortness of breath and work of breathing",
   "src": [
    "VS",
    "T"
   ],
   "stages": {
    "0": {
     "text": "16/min · breathing easier"
    },
    "1": {
     "text": "24/min · shortness of breath, orthopnea",
     "flag": "Abnormal"
    },
    "2": {
     "text": "28/min · shortness of breath continues",
     "flag": "Abnormal"
    },
    "3": {
     "text": "32/min · labored breathing, cyanosis developing",
     "flag": "Critical"
    },
    "4": {
     "text": "No pulse, no breathing",
     "flag": "Critical"
    },
    "5": {
     "text": "No pulse, no breathing",
     "flag": "Critical"
    }
   }
  },
  "spo2": {
   "label": "Oxygen saturation",
   "ref": "Normal 95–100% · <95% supplemental O₂ · <86% severe hypoxia",
   "src": [
    "VS",
    "T"
   ],
   "stages": {
    "0": {
     "text": "97%"
    },
    "1": {
     "text": "93% · mild hypoxia",
     "flag": "Abnormal"
    },
    "2": {
     "text": "90% · moderate hypoxia",
     "flag": "Abnormal"
    },
    "3": {
     "text": "84% · severe hypoxia",
     "flag": "Critical"
    },
    "4": {
     "text": "SpO₂ not detectable (no pulse)",
     "flag": "Critical"
    },
    "5": {
     "text": "SpO₂ not detectable",
     "flag": "Critical"
    }
   }
  },
  "loc": {
   "label": "Level of consciousness",
   "stages": {
    "0": "Improving",
    "1": "Restless",
    "2": "Confused",
    "3": "Altered level of consciousness → unresponsive",
    "4": "Unresponsive",
    "5": "Unresponsive"
   }
  },
  "pain": {
   "label": "Pain",
   "stages": {
    "0": "Pain relieved",
    "1": "Sharp chest pain with expiration or coughing",
    "2": "Sharp chest pain with expiration or coughing",
    "3": "Sharp chest pain with expiration or coughing",
    "4": "—",
    "5": "—"
   }
  },
  "symptomsByStage": {
   "0": [
    "Symptoms improving after the fluid around the heart is removed"
   ],
   "2": [
    "Confusion",
    "Decreased urine output (<30 mL/hr)"
   ],
   "3": [
    "Mottled, cyanotic skin",
    "Altered level of consciousness",
    "Anuria"
   ],
   "4": [
    "Unresponsive",
    "No pulse",
    "No breathing"
   ],
   "5": [
    "No signs of life"
   ]
  }
 },
 "presentingSymptoms": [
  "Sharp chest pain — pain during expiration or coughing",
  "Orthopnea — difficulty breathing when lying flat",
  "Shortness of breath — even at rest or with minimal exertion"
 ],
 "variants": [
  {
   "id": "trauma",
   "history": "History: recent chest injury.",
   "cause": "Chest trauma is a listed cause of cardiac tamponade (Cardiac Tamponade note).",
   "src": [
    "T",
    "TP"
   ],
   "itemOverrides": {
    "t_cause": {
     "text": "The chest injury is being managed by the provider"
    }
   }
  },
  {
   "id": "pericarditis",
   "history": "History: pericarditis.",
   "cause": "Pericarditis is a listed cause; the PDF note adds pericarditis with bacteria-containing fluid. A large effusion compressing the heart is the complication that becomes tamponade (Pericarditis note).",
   "src": [
    "T",
    "TP",
    "PC"
   ],
   "itemOverrides": {
    "d_peric": {
     "v": "acceptable",
     "why": "Pericarditis is the underlying cause in this patient's history, and the Pericarditis note names cardiac tamponade as its life-threatening complication. It is the cause, not the current life-threatening problem — the compression of the heart is the priority.",
     "resp": "Partly correct: pericarditis is the cause, but the diagnosis to prioritize is the tamponade it has produced."
    },
    "t_cause": {
     "text": "IV antibiotics started for the bacterial infection, guided by the fluid culture"
    },
    "l_pfluid": {
     "text": "Cloudy fluid · culture: bacteria identified, antibiotic sensitivities reported · cytology: no malignant cells"
    }
   }
  },
  {
   "id": "cancer",
   "history": "History: cancer.",
   "cause": "Cancer is a listed cause of cardiac tamponade (Cardiac Tamponade note); treating the underlying cause includes addressing cancer.",
   "src": [
    "T"
   ],
   "itemOverrides": {
    "t_cause": {
     "text": "Treatment of the cancer has been planned with the provider"
    },
    "l_pfluid": {
     "text": "Fluid · culture: no growth · cytology: malignant cells present"
    }
   }
  },
  {
   "id": "kidney",
   "history": "History: kidney failure.",
   "cause": "Kidney failure is a listed cause of cardiac tamponade (Cardiac Tamponade note); the Pericarditis note links renal failure with uremic pericarditis.",
   "src": [
    "T",
    "PC"
   ],
   "itemOverrides": {
    "t_cause": {
     "text": "Management of the kidney failure has been arranged with the provider"
    },
    "l_pfluid": {
     "text": "Straw-colored fluid · culture: no growth · cytology: no malignant cells"
    }
   }
  },
  {
   "id": "procedure",
   "history": "History: recent cardiac procedure.",
   "cause": "Cardiac procedures are a listed cause of cardiac tamponade (Cardiac Tamponade note); the Pericarditis note also lists post-cardiac surgery.",
   "src": [
    "T",
    "PC"
   ],
   "itemOverrides": {
    "t_cause": {
     "text": "The provider is addressing the cause related to the recent cardiac procedure"
    }
   }
  }
 ],
 "difficulty": {
  "easy": {
   "label": "Easy",
   "startStage": 1,
   "paceMin": 30,
   "hint": true,
   "showHistory": true,
   "penalty": 0.8
  },
  "moderate": {
   "label": "Moderate",
   "startStage": 1,
   "paceMin": 20,
   "hint": false,
   "showHistory": true,
   "penalty": 1
  },
  "hard": {
   "label": "Hard",
   "startStage": 2,
   "paceMin": 12,
   "hint": false,
   "showHistory": true,
   "penalty": 1.15
  },
  "expert": {
   "label": "Expert",
   "startStage": 2,
   "paceMin": 8,
   "hint": false,
   "showHistory": false,
   "penalty": 1.3
  }
 },
 "hint": "Which three findings make up Beck's triad, and which one can you find by asking about breathing in and out?",
 "settings": {
  "holdMin": 15,
  "drainParMin": {
   "easy": 25,
   "moderate": 20,
   "hard": 15,
   "expert": 12
  }
 },
 "items": [
  {
   "id": "v_bp",
   "cat": "vitals",
   "name": "Blood pressure and pulse pressure",
   "v": "appropriate",
   "key": true,
   "monitor": "bp",
   "min": 0.5,
   "src": [
    "T",
    "VS"
   ],
   "why": "Hypotension is part of Beck's triad. A narrow pulse pressure shows decreased cardiac output because the compressed heart cannot fill. Hypotension is defined as <90/60 in the Vital Signs note.",
   "reveal": [
    "bp"
   ]
  },
  {
   "id": "v_hr",
   "cat": "vitals",
   "name": "Heart rate",
   "v": "appropriate",
   "key": true,
   "monitor": "hr",
   "min": 0.5,
   "src": [
    "T",
    "VS"
   ],
   "why": "The Monitor section lists tachycardia. A heart rate >100 means less filling time and less cardiac output; tachycardia is also the first compensatory sign of shock.",
   "reveal": [
    "hr"
   ]
  },
  {
   "id": "v_ecg",
   "cat": "vitals",
   "name": "Cardiac rhythm (ECG monitor)",
   "v": "appropriate",
   "monitor": "ecg",
   "min": 0.5,
   "src": [
    "T",
    "TP"
   ],
   "why": "The ECG may show sinus tachycardia, low-voltage QRS or electrical alternans — one QRS up and the next QRS down.",
   "reveal": [
    "ecg"
   ]
  },
  {
   "id": "v_resp",
   "cat": "vitals",
   "name": "Respiratory rate and work of breathing",
   "v": "appropriate",
   "monitor": "resp",
   "min": 0.5,
   "src": [
    "T",
    "VS"
   ],
   "why": "Respiratory status, shortness of breath and work of breathing are monitored. Orthopnea and shortness of breath at rest are presenting symptoms.",
   "reveal": [
    "resp"
   ]
  },
  {
   "id": "v_spo2",
   "cat": "vitals",
   "name": "Oxygen saturation (SpO₂)",
   "v": "appropriate",
   "monitor": "spo2",
   "min": 0.5,
   "src": [
    "T",
    "VS"
   ],
   "why": "Oxygen saturation is monitored in tamponade. Per the Vital Signs note, SpO₂ <95% means supplemental oxygen.",
   "reveal": [
    "spo2"
   ]
  },
  {
   "id": "v_jvd",
   "cat": "vitals",
   "name": "Neck veins",
   "v": "appropriate",
   "key": true,
   "min": 0.5,
   "src": [
    "T"
   ],
   "text": "Jugular venous distention (JVD) is present",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "Neck veins no longer distended",
     "flag": ""
    }
   },
   "ref": "Beck's triad finding",
   "why": "JVD is part of Beck's triad. Neck-vein distention suggests blood is backing up because the heart cannot fill properly."
  },
  {
   "id": "v_heart",
   "cat": "vitals",
   "name": "Heart sounds",
   "v": "appropriate",
   "key": true,
   "min": 0.5,
   "src": [
    "T"
   ],
   "text": "Muffled or diminished heart tones",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "Heart sounds clear and normal",
     "flag": ""
    }
   },
   "ref": "Beck's triad finding",
   "why": "Muffled or diminished heart sounds are part of Beck's triad. They are caused by fluid around the heart."
  },
  {
   "id": "v_pulsus",
   "cat": "vitals",
   "name": "Blood pressure during breathing in and out",
   "v": "appropriate",
   "key": true,
   "min": 1,
   "src": [
    "T",
    "TP"
   ],
   "text": "Systolic pressure falls from 84 to 72 mmHg when the patient breathes in while the diastolic stays at 64, so the two numbers move closer together",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "No significant drop on inspiration (112/76 → 110/76)",
     "flag": ""
    },
    "2": {
     "text": "Systolic pressure falls from 76 to 62 mmHg on inspiration while the diastolic stays at 58",
     "flag": "Abnormal"
    },
    "3": {
     "text": "Systolic pressure falls from 64 to 50 mmHg on inspiration while the diastolic stays at 50",
     "flag": "Critical"
    }
   },
   "ref": "Normal: a small drop on inspiration · Pulsus paradoxus: drop >10 mmHg",
   "why": "Pulsus paradoxus supports tamponade: when the patient breathes in the compressed heart has even less room to fill, so less blood is pumped out."
  },
  {
   "id": "v_perf",
   "cat": "vitals",
   "name": "Skin and peripheral pulses",
   "v": "appropriate",
   "min": 0.5,
   "src": [
    "T",
    "SH"
   ],
   "text": "Cool, clammy skin and weak pulses",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "Skin warm and dry, pulses strong",
     "flag": ""
    },
    "3": {
     "text": "Cool, clammy, mottled and cyanotic skin; weak pulses",
     "flag": "Critical"
    }
   },
   "ref": "Poor-perfusion signs: cool clammy skin, weak pulses",
   "why": "Signs of poor perfusion — cool clammy skin and weak pulses — are monitored in tamponade and indicate worsening shock."
  },
  {
   "id": "v_uop",
   "cat": "vitals",
   "name": "Urine output",
   "v": "appropriate",
   "min": 0.5,
   "src": [
    "T",
    "VS"
   ],
   "text": "Urine output 25 mL/hr — decreased",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "Urine output recovering toward the goal of >0.5 mL/kg/hr",
     "flag": ""
    },
    "2": {
     "text": "Urine output 18 mL/hr (<30 mL/hr, oliguria)",
     "flag": "Critical"
    },
    "3": {
     "text": "Anuric (<30 mL/hr)",
     "flag": "Critical"
    }
   },
   "ref": "Goal >0.5 mL/kg/hr · <30 mL/hr = oliguria",
   "why": "Decreased urine output is listed in the Monitor section and reflects reduced kidney perfusion as cardiac output falls."
  },
  {
   "id": "v_loc",
   "cat": "vitals",
   "name": "Level of consciousness and restlessness",
   "v": "appropriate",
   "min": 0.5,
   "src": [
    "T",
    "SH"
   ],
   "text": "Restless but answers questions",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "Alert, calm and oriented",
     "flag": ""
    },
    "2": {
     "text": "Confused",
     "flag": "Abnormal"
    },
    "3": {
     "text": "Altered level of consciousness → unresponsive",
     "flag": "Critical"
    }
   },
   "ref": "Poor-perfusion signs: confusion, restlessness",
   "why": "Confusion and restlessness are poor-perfusion signs to monitor. In late shock, altered level of consciousness progresses toward unresponsiveness."
  },
  {
   "id": "l_lactate",
   "cat": "labs",
   "name": "Lactate",
   "v": "acceptable",
   "min": 1,
   "src": [
    "SH",
    "BM"
   ],
   "text": "2.8 mmol/L — elevated",
   "byStage": {
    "0": {
     "text": "1.6 mmol/L — normal",
     "flag": "Normal"
    },
    "2": {
     "text": "3.9 mmol/L — elevated",
     "flag": "Elevated"
    },
    "3": {
     "text": "5.4 mmol/L — critically elevated",
     "flag": "Critical"
    }
   },
   "ref": ">2 mmol/L = tissue hypoperfusion",
   "why": "The Shock Management note lists lactate among the initial labs for all types of shock, and the Cardiac Biomarkers note uses it to assess shock severity. It is supportive, not a diagnostic test for tamponade.",
   "flag": "Elevated"
  },
  {
   "id": "l_abg",
   "cat": "labs",
   "name": "Arterial blood gases (ABG)",
   "v": "acceptable",
   "min": 1,
   "src": [
    "SH",
    "BM",
    "IV"
   ],
   "text": "pH 7.34 · PaCO₂ 33 · HCO₃ 19 — early metabolic acidosis",
   "byStage": {
    "0": {
     "text": "pH 7.40 · PaCO₂ 40 · HCO₃ 24 — normal",
     "flag": "Normal"
    },
    "2": {
     "text": "pH 7.29 · PaCO₂ 31 · HCO₃ 15 — metabolic acidosis",
     "flag": "Abnormal"
    },
    "3": {
     "text": "pH 7.18 · PaCO₂ 30 · HCO₃ 11 — severe metabolic acidosis",
     "flag": "Critical"
    }
   },
   "ref": "pH 7.35–7.45 · PaCO₂ 35–45 mmHg · HCO₃ 22–26 mEq/L",
   "why": "ABG is listed among the initial labs for all types of shock; metabolic acidosis appears in late shock. It assesses shock severity but does not confirm tamponade.",
   "flag": "Abnormal"
  },
  {
   "id": "l_bmp",
   "cat": "labs",
   "name": "Basic metabolic panel (BUN / creatinine)",
   "v": "acceptable",
   "min": 1,
   "src": [
    "SH",
    "BM"
   ],
   "text": "BUN 26 · creatinine 1.3 — mildly elevated",
   "flag": "Elevated",
   "ref": "BUN 7–20 mg/dL · creatinine 0.6–1.2 mg/dL",
   "why": "BMP is listed among initial labs for shock, and the Cardiac Biomarkers note states BUN/creatinine rise with reduced cardiac output. It supports the picture but is not diagnostic.",
   "byStage": {
    "0": {
     "text": "BUN 18 · creatinine 1.0 — normal",
     "flag": "Normal"
    },
    "2": {
     "text": "BUN 34 · creatinine 1.7 — elevated",
     "flag": "Elevated"
    },
    "3": {
     "text": "BUN 45 · creatinine 2.4 — markedly elevated",
     "flag": "Critical"
    }
   }
  },
  {
   "id": "l_cbc",
   "cat": "labs",
   "name": "Complete blood count (CBC)",
   "v": "acceptable",
   "min": 1,
   "src": [
    "SH"
   ],
   "text": "WBC 8.4 · Hgb 13.2 · platelets 245 — within normal limits",
   "ref": "WBC 4.5–11 ×10³/µL · Hgb 12–17.5 g/dL · platelets 150–400 ×10³/µL",
   "why": "CBC is listed among the initial labs for all types of shock. It is supportive and does not diagnose tamponade.",
   "flag": "Normal"
  },
  {
   "id": "l_coag",
   "cat": "labs",
   "name": "Coagulation studies (PT/INR, aPTT)",
   "v": "acceptable",
   "min": 1,
   "src": [
    "SH",
    "AL",
    "CC"
   ],
   "text": "INR 1.0 · aPTT 29 sec — within normal limits",
   "ref": "INR 0.8–1.2 · aPTT 25–35 sec (therapeutic on warfarin: INR 2–3; on heparin: aPTT 45–80 sec)",
   "why": "Coagulation studies are listed among the initial labs for shock and are reviewed before invasive procedures. Bleeding into the pericardial space is a listed cause of tamponade.",
   "flag": "Normal"
  },
  {
   "id": "l_trop",
   "cat": "labs",
   "name": "Cardiac biomarkers (troponin)",
   "v": "acceptable",
   "min": 1,
   "src": [
    "BM",
    "PC",
    "T"
   ],
   "text": "Troponin I 0.02 ng/mL — within normal limits",
   "review": "Classification inferred: the notes use troponin for MI, and the tamponade note differentiates MI by history and ECG.",
   "ref": "Troponin I <0.04 ng/mL",
   "why": "Troponin is the gold standard for MI. It can help rule MI in or out, but it does not diagnose tamponade; the tamponade note separates MI by pain radiation, absence of cough and ECG.",
   "flag": "Normal"
  },
  {
   "id": "l_bnp",
   "cat": "labs",
   "name": "B-type natriuretic peptide (BNP)",
   "v": "acceptable",
   "min": 1,
   "src": [
    "BM"
   ],
   "text": "BNP 62 pg/mL — normal",
   "review": "Classification inferred from the Cardiac Biomarkers note (rules heart failure in or out).",
   "ref": "BNP <100 pg/mL · NT-proBNP <300 pg/mL",
   "why": "BNP helps rule heart failure in or out as the cause of dyspnea. It does not diagnose tamponade.",
   "flag": "Normal"
  },
  {
   "id": "l_ckmb",
   "cat": "labs",
   "name": "CK-MB and myoglobin",
   "v": "unnecessary",
   "min": 1,
   "src": [
    "BM"
   ],
   "text": "CK-MB and myoglobin within normal limits",
   "review": "Classification inferred: these markers are used for MI in the notes.",
   "ref": "Myoglobin rises 1–3 hr after MI · CK-MB rises 4–6 hr",
   "why": "CK-MB and myoglobin are used to diagnose or rule out MI and detect re-infarction. They are not part of the tamponade work-up (echocardiogram, chest X-ray, ECG).",
   "flag": "Normal"
  },
  {
   "id": "l_ddimer",
   "cat": "labs",
   "name": "D-dimer",
   "v": "unnecessary",
   "min": 1,
   "src": [
    "PE",
    "T"
   ],
   "text": "D-dimer negative",
   "review": "Classification inferred: D-dimer is a PE test in the notes.",
   "ref": "Sensitive, not specific; a negative result rules out PE",
   "why": "D-dimer is used when PE is suspected. Blood-tinged sputum points toward PE, and nothing in this presentation does.",
   "flag": "Normal"
  },
  {
   "id": "l_bcx",
   "cat": "labs",
   "name": "Blood cultures",
   "v": "unnecessary",
   "min": 1,
   "src": [
    "SH",
    "T"
   ],
   "text": "No growth to date",
   "review": "Classification inferred from the Shock Management note (blood cultures listed for sepsis).",
   "ref": "—",
   "why": "Blood cultures are listed for septic shock. In tamponade the fluid that is cultured is the pericardial fluid obtained at pericardiocentesis.",
   "flag": "Normal"
  },
  {
   "id": "l_lipid",
   "cat": "labs",
   "name": "Lipid panel",
   "v": "unnecessary",
   "min": 1,
   "src": [
    "BM"
   ],
   "text": "Total cholesterol 182 mg/dL — in the desired range (<200)",
   "review": "Classification inferred: the lipid panel is a cardiovascular risk test in the notes.",
   "ref": "Total cholesterol <200 mg/dL · LDL <70 mg/dL in high-risk patients",
   "why": "A lipid panel addresses long-term cardiovascular risk and does nothing for an emergency in which fluid is compressing the heart.",
   "flag": "Normal"
  },
  {
   "id": "l_pfluid",
   "cat": "labs",
   "name": "Analysis of fluid obtained during a procedure (culture, cytology, chemistry)",
   "v": "appropriate",
   "when": "drained",
   "min": 1,
   "src": [
    "T",
    "TP"
   ],
   "text": "Bloody fluid · culture: no growth · cytology: no malignant cells",
   "ref": "Culture identifies bacteria and antibiotic sensitivity",
   "prematureWhy": "There is no pericardial fluid to analyse yet. The fluid is obtained by pericardiocentesis, then sent for culture, cytology and chemistry.",
   "why": "Drained fluid is sent for culture, cytology and chemistry. Culture identifies bacteria and their antibiotic sensitivity, which guides treatment of the underlying cause.",
   "flag": "Abnormal"
  },
  {
   "id": "i_echo",
   "cat": "dx",
   "name": "Echocardiogram",
   "v": "appropriate",
   "key": true,
   "min": 3,
   "src": [
    "T"
   ],
   "text": "Pericardial effusion with compression of the heart chambers",
   "flag": "Critical",
   "byStage": {
    "0": {
     "text": "Effusion drained; the heart chambers are no longer compressed",
     "flag": ""
    }
   },
   "ref": "The key diagnostic test",
   "why": "The echocardiogram is the key test: it shows the pericardial effusion and compression of the heart chambers."
  },
  {
   "id": "i_ecg",
   "cat": "dx",
   "name": "12-lead ECG",
   "v": "appropriate",
   "min": 3,
   "src": [
    "T",
    "TP",
    "PC"
   ],
   "text": "Sinus tachycardia · low-voltage QRS · electrical alternans (alternating QRS height)",
   "flag": "Abnormal",
   "byStage": {
    "0": {
     "text": "Sinus rhythm; QRS voltage normalizing, no alternans",
     "flag": ""
    }
   },
   "ref": "Pericarditis (for comparison): diffuse ST elevation with PR depression · MI: territory-specific ST elevation with reciprocal changes",
   "why": "The ECG may show low-voltage QRS, sinus tachycardia or electrical alternans. It also helps separate tamponade from MI and pericarditis."
  },
  {
   "id": "i_cxr",
   "cat": "dx",
   "name": "Chest X-ray",
   "v": "acceptable",
   "min": 3,
   "src": [
    "T"
   ],
   "text": "May show an enlarged, water-bottle-shaped heart silhouette",
   "flag": "Abnormal",
   "ref": "Supportive, not the key test",
   "why": "A chest X-ray may show a water-bottle-shaped heart. It supports the diagnosis, but the echocardiogram is the key test."
  },
  {
   "id": "i_aline",
   "cat": "dx",
   "name": "Arterial line (continuous blood pressure monitoring)",
   "v": "acceptable",
   "min": 5,
   "src": [
    "SH",
    "AL"
   ],
   "text": "Continuous blood pressure monitoring in place; follow trends and MAP (goal ≥65 mmHg)",
   "flag": "",
   "ref": "MAP = (SBP + 2 × DBP) ÷ 3 · normal 70–100 mmHg",
   "why": "Arterial and central lines are used in severe shock, and an A-line gives continuous blood pressure monitoring. It monitors the problem; it does not treat it.",
   "reveal": [
    "bp"
   ]
  },
  {
   "id": "i_cath",
   "cat": "dx",
   "name": "Cardiac catheterization / coronary angiography",
   "v": "incorrect",
   "delay": true,
   "min": 15,
   "src": [
    "CC"
   ],
   "text": "Coronary arteries open — no significant narrowing or blockage",
   "flag": "Normal",
   "ref": "Hemodynamic instability is a listed precaution unless performed emergently",
   "why": "Catheterization images the coronary arteries to find narrowing or blockage. The cause here is fluid around the heart, not a coronary blockage, and hemodynamic instability is a precaution. Time spent here delays relief of the compression."
  },
  {
   "id": "i_ctpa",
   "cat": "dx",
   "name": "CT pulmonary angiography (CTPA)",
   "v": "unnecessary",
   "delay": true,
   "min": 15,
   "src": [
    "PE"
   ],
   "text": "No clot seen in the pulmonary arteries",
   "flag": "Normal",
   "ref": "Gold standard for diagnosing PE",
   "why": "CTPA is the gold standard for PE. Nothing in the presentation points to PE, and the key test for this patient is the bedside echocardiogram."
  },
  {
   "id": "i_vq",
   "cat": "dx",
   "name": "Ventilation/perfusion (V/Q) scan",
   "v": "unnecessary",
   "delay": true,
   "min": 15,
   "src": [
    "PE"
   ],
   "text": "Normal ventilation/perfusion scan — no mismatch",
   "flag": "Normal",
   "ref": "Used for PE when CT is contraindicated",
   "why": "A V/Q scan is a PE test used when CT is contraindicated. It does not address a heart that cannot fill."
  },
  {
   "id": "d_tamp",
   "cat": "diagnosis",
   "name": "Cardiac tamponade",
   "v": "appropriate",
   "correct": true,
   "src": [
    "T",
    "TP",
    "NG"
   ],
   "why": "Beck's triad (hypotension, JVD, muffled heart sounds) plus pulsus paradoxus point to tamponade: fluid in the pericardial sac compresses the heart, the ventricles cannot fill, stroke volume and cardiac output fall, and obstructive shock follows.",
   "resp": "Correct. This is the underlying diagnosis."
  },
  {
   "id": "d_obs",
   "cat": "diagnosis",
   "name": "Obstructive shock",
   "v": "acceptable",
   "partial": true,
   "src": [
    "T",
    "SH"
   ],
   "why": "Obstructive shock is the hemodynamic complication — tamponade quickly leads to decreased cardiac output and obstructive shock — not the underlying diagnosis. Name the cause of the obstruction (tamponade, tension pneumothorax, PE).",
   "resp": "Partly correct: this is the complication. Which condition is causing the obstruction?"
  },
  {
   "id": "d_pe",
   "cat": "diagnosis",
   "name": "Pulmonary embolism",
   "v": "incorrect",
   "src": [
    "PE",
    "T",
    "SH"
   ],
   "why": "PE is also an obstructive cause, but it presents with sudden dyspnea, hemoptysis, crackles and a sense of impending doom, and blood-tinged sputum points toward PE. Muffled heart sounds and pulsus paradoxus do not fit PE.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_ptx",
   "cat": "diagnosis",
   "name": "Tension pneumothorax",
   "v": "incorrect",
   "src": [
    "PX",
    "SH"
   ],
   "why": "Tension pneumothorax shows tracheal deviation away from the affected side and absent breath sounds, along with hypotension, tachycardia and JVD. Beck's triad (muffled heart tones) is the tamponade pattern.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_mi",
   "cat": "diagnosis",
   "name": "Myocardial infarction",
   "v": "incorrect",
   "src": [
    "T",
    "MI",
    "PC"
   ],
   "why": "MI causes sudden, crushing pain radiating to the left arm or jaw, with no positional change; MI does not typically present with cough. Pain with expiration or coughing, plus Beck's triad, favors tamponade.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_cs",
   "cat": "diagnosis",
   "name": "Cardiogenic shock",
   "v": "incorrect",
   "src": [
    "SH"
   ],
   "why": "Cardiogenic shock is pump failure (MI, HF, cardiomyopathy) with JVD, crackles, S3 gallop and frothy sputum. Here the pump is being compressed from outside, producing obstructive shock with muffled heart sounds.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_hs",
   "cat": "diagnosis",
   "name": "Hypovolemic shock",
   "v": "incorrect",
   "src": [
    "SH"
   ],
   "why": "Hypovolemic shock from blood or fluid loss shows flat neck veins. This patient has jugular venous distention.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_sep",
   "cat": "diagnosis",
   "name": "Septic shock",
   "v": "incorrect",
   "src": [
    "SH"
   ],
   "why": "Early septic shock shows warm, flushed skin, fever and elevated WBC. This patient has cool, clammy skin and the findings of Beck's triad.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_peric",
   "cat": "diagnosis",
   "name": "Acute pericarditis",
   "v": "incorrect",
   "src": [
    "PC",
    "T"
   ],
   "why": "Pericarditis classically gives a friction rub, diffuse ST elevation with PR depression, and pain relieved by leaning forward. Tamponade is its complication: fluid accumulates, compresses the heart and produces Beck's triad.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_hf",
   "cat": "diagnosis",
   "name": "Heart failure",
   "v": "incorrect",
   "src": [
    "MI",
    "SH"
   ],
   "why": "Left heart failure causes crackles, pulmonary edema and PND; right heart failure causes JVD with peripheral edema, ascites and weight gain, developing gradually. Muffled heart tones and pulsus paradoxus are not heart-failure findings.",
   "resp": "Incorrect. Reconsider the cues."
  },
  {
   "id": "d_arrest",
   "cat": "diagnosis",
   "name": "Cardiac arrest",
   "v": "incorrect",
   "src": [
    "MI",
    "CPR"
   ],
   "why": "Cardiac arrest is a sudden stop of heart activity with no pulse, no breathing and unconsciousness. This patient still has a pulse. If PEA develops, tamponade is one of the reversible causes (the 5 H's and 5 T's).",
   "resp": "Incorrect: the patient has a pulse."
  },
  {
   "id": "m_ns",
   "cat": "meds",
   "name": "Isotonic IV fluid (0.9% normal saline)",
   "v": "appropriate",
   "key": true,
   "min": 1,
   "src": [
    "T",
    "IV",
    "SH",
    "CS"
   ],
   "fx": {
    "hydrate": true
   },
   "why": "Intravenous fluids maintain blood pressure and cardiac output, and the patient should be hydrated before any fluid aspiration to prevent hypotension. Isotonic fluid stays in the vessels. Fluids support the patient; they do not correct the obstruction.",
   "resp": "IV fluid is helping to maintain blood pressure and cardiac output. The fluid around the heart has not been removed."
  },
  {
   "id": "m_hypo",
   "cat": "meds",
   "name": "Hypotonic IV fluid (0.45% saline)",
   "v": "incorrect",
   "min": 1,
   "src": [
    "IV"
   ],
   "why": "Hypotonic fluid moves into cells rather than staying in the vessels, and it is used for DKA and high sodium. It does not support circulating volume the way isotonic fluid does.",
   "resp": "Incorrect fluid type. Circulating volume and blood pressure are not supported."
  },
  {
   "id": "m_hyper",
   "cat": "meds",
   "name": "Hypertonic IV fluid (3% saline)",
   "v": "incorrect",
   "min": 1,
   "src": [
    "IV"
   ],
   "why": "Hypertonic saline pulls fluid out of cells and is used for cerebral edema or severe hyponatremia. Risks include fluid overload and high blood pressure. It is not the fluid chosen to hydrate before aspiration.",
   "resp": "Incorrect fluid type. No support for the failing circulation."
  },
  {
   "id": "m_lasix",
   "cat": "meds",
   "name": "Furosemide (Lasix) IV",
   "v": "dangerous",
   "min": 1,
   "src": [
    "T",
    "CM",
    "MI"
   ],
   "fx": {
    "stage": 1
   },
   "why": "Diuretics are on the AVOID list: they lower preload, and the heart already cannot fill properly. Furosemide is a heart-failure drug that reduces fluid volume and preload.",
   "resp": "Incorrect! The patient's preload has decreased and cardiac output is falling."
  },
  {
   "id": "m_ntg",
   "cat": "meds",
   "name": "Nitroglycerin IV/sublingual",
   "v": "dangerous",
   "min": 1,
   "src": [
    "T",
    "CM",
    "MI"
   ],
   "fx": {
    "stage": 1
   },
   "why": "Vasodilators are on the AVOID list because they lower preload. Nitroglycerin dilates veins and decreases preload, and the Cardiovascular Medications note says to hold it when systolic BP is <90.",
   "resp": "Incorrect! Preload has dropped and the blood pressure is falling."
  },
  {
   "id": "m_ace",
   "cat": "meds",
   "name": "Lisinopril (ACE inhibitor)",
   "v": "dangerous",
   "min": 1,
   "src": [
    "T",
    "CM"
   ],
   "fx": {
    "stage": 1
   },
   "why": "ACE inhibitors cause vasodilation, and vasodilators are on the AVOID list because they lower preload when the heart already cannot fill.",
   "resp": "Incorrect! Vasodilation is lowering preload and the blood pressure is dropping."
  },
  {
   "id": "m_hep",
   "cat": "meds",
   "name": "Heparin IV",
   "v": "dangerous",
   "min": 1,
   "src": [
    "PC",
    "T",
    "CM"
   ],
   "review": "Inferred: the Pericarditis note says to avoid anticoagulants (bleeding risk into the pericardium), and bleeding into the pericardial space is a listed cause of tamponade.",
   "fx": {
    "stage": 1
   },
   "why": "The Pericarditis note advises avoiding anticoagulants because of the bleeding risk into the pericardium, and bleeding into the pericardial space is a listed cause of cardiac tamponade.",
   "resp": "Incorrect! Bleeding risk into the pericardial space — compression of the heart is worsening."
  },
  {
   "id": "m_tpa",
   "cat": "meds",
   "name": "Alteplase (tPA)",
   "v": "incorrect",
   "min": 1,
   "src": [
    "CM",
    "SH",
    "PE"
   ],
   "review": "Classification inferred: the notes use tPA for STEMI, stroke and massive PE.",
   "why": "tPA dissolves clots in STEMI, ischemic stroke or massive PE. Tamponade is not a clot problem, and the note requires close monitoring for bleeding.",
   "resp": "Not indicated for this condition. No improvement in the patient's condition."
  },
  {
   "id": "m_nore",
   "cat": "meds",
   "name": "Norepinephrine infusion",
   "v": "unnecessary",
   "min": 1,
   "src": [
    "SH",
    "CS"
   ],
   "review": "Classification inferred: the Shock Management note says vasopressors alone will not fix an obstruction.",
   "why": "For obstructive shock the obstruction must be removed — no fluids or vasopressors alone will fix it. Norepinephrine is first-line mainly in septic shock.",
   "resp": "The obstruction is unchanged. The medication does not treat the cause."
  },
  {
   "id": "m_dobu",
   "cat": "meds",
   "name": "Dobutamine infusion",
   "v": "incorrect",
   "min": 1,
   "src": [
    "SH"
   ],
   "why": "Dobutamine increases contractility and is used in cardiogenic shock with decreased EF. The problem here is external compression, not a weak pump.",
   "resp": "Not indicated for this condition. The obstruction is unchanged."
  },
  {
   "id": "m_adeno",
   "cat": "meds",
   "name": "Adenosine rapid IV push",
   "v": "incorrect",
   "min": 1,
   "src": [
    "CM",
    "CS"
   ],
   "why": "Adenosine is first-line for SVT. Sinus tachycardia is treated by treating the cause, and here the cause is the compressed heart.",
   "resp": "Not indicated. The tachycardia is a response to the underlying problem."
  },
  {
   "id": "m_asa",
   "cat": "meds",
   "name": "Aspirin 325 mg",
   "v": "incorrect",
   "min": 1,
   "src": [
    "CM",
    "MI"
   ],
   "review": "Classification inferred: the notes give aspirin for suspected MI.",
   "why": "Aspirin is given immediately in suspected MI. This is not an MI presentation, and aspirin does not relieve compression of the heart.",
   "resp": "Not indicated for this condition. No change in the patient."
  },
  {
   "id": "m_epi",
   "cat": "meds",
   "name": "Epinephrine 1 mg IV",
   "v": "incorrect",
   "min": 1,
   "src": [
    "CPR",
    "SH"
   ],
   "why": "Epinephrine is given for cardiac arrest and anaphylaxis; side effects include tachyarrhythmias and hypertension. This patient is not in arrest.",
   "resp": "Not indicated while the patient has a pulse."
  },
  {
   "id": "m_atro",
   "cat": "meds",
   "name": "Atropine IV",
   "v": "incorrect",
   "min": 1,
   "src": [
    "CPR"
   ],
   "why": "Atropine is for symptomatic bradycardia (not asystole). This patient is tachycardic.",
   "resp": "Not indicated. No change in the patient."
  },
  {
   "id": "t_pericent",
   "cat": "tx",
   "name": "Pericardiocentesis",
   "v": "appropriate",
   "key": true,
   "min": 3,
   "src": [
    "T",
    "TP",
    "SH",
    "ES"
   ],
   "fx": {
    "drain": true
   },
   "why": "Pericardiocentesis removes fluid from the pericardial sac with a needle. It is both therapeutic and diagnostic. Even a small amount of removed fluid can quickly improve cardiac output. Removing the obstruction is the treatment for obstructive shock.",
   "resp": "The patient's condition has improved following pericardial fluid drainage."
  },
  {
   "id": "t_cause",
   "cat": "tx",
   "name": "Treat the underlying cause (infection, cancer, autoimmune disease)",
   "v": "appropriate",
   "min": 1,
   "src": [
    "T",
    "TP"
   ],
   "text": "Treatment of the underlying cause has been started with the provider",
   "why": "Treatment of the underlying cause addresses the root problem — such as infection, cancer or autoimmune disease — after the immediate threat is managed. Culture of the drained fluid guides antibiotic choice.",
   "resp": "The underlying cause is being addressed with the provider.",
   "flag": ""
  },
  {
   "id": "t_window",
   "cat": "tx",
   "name": "Surgical pericardial window",
   "v": "premature",
   "min": 5,
   "src": [
    "T"
   ],
   "why": "A pericardial window (surgical drainage) may be considered for recurrent tamponade. It is not the first emergency step; needle pericardiocentesis is.",
   "resp": "Not the first step now. No change in the patient."
  },
  {
   "id": "t_ppv",
   "cat": "tx",
   "name": "Positive-pressure ventilation (intubation / BiPAP)",
   "v": "dangerous",
   "min": 3,
   "src": [
    "T",
    "CPR"
   ],
   "fx": {
    "stage": 1
   },
   "why": "Positive-pressure ventilation should be avoided when possible: it reduces venous return and can drop cardiac output further.",
   "resp": "Incorrect! Venous return has decreased and cardiac output is falling."
  },
  {
   "id": "t_obs",
   "cat": "tx",
   "name": "Observe and reassess later; no immediate intervention",
   "v": "dangerous",
   "delay": true,
   "min": 10,
   "src": [
    "T",
    "TP"
   ],
   "fx": {
    "stage": 1
   },
   "why": "Cardiac tamponade is life-threatening and requires immediate medical attention to prevent severe complications or death. Waiting delays the definitive step.",
   "resp": "Incorrect! The delay has allowed the patient's cardiac output to continue to decrease."
  },
  {
   "id": "t_defib",
   "cat": "tx",
   "name": "Defibrillation / cardioversion",
   "v": "incorrect",
   "min": 1,
   "src": [
    "CPR",
    "CS"
   ],
   "why": "Defibrillation is for shockable rhythms (V-fib, pulseless V-tach). PEA and asystole are non-shockable, and sinus tachycardia is treated by treating the cause.",
   "resp": "No shockable rhythm. The shock did not help."
  },
  {
   "id": "t_needle",
   "cat": "tx",
   "name": "Needle decompression (2nd intercostal space, midclavicular line)",
   "v": "incorrect",
   "min": 3,
   "src": [
    "SH",
    "PX"
   ],
   "why": "Needle decompression is the obstructive-shock treatment for tension pneumothorax. For tamponade the matching treatment is pericardiocentesis.",
   "resp": "Wrong obstruction. The compression of the heart is unchanged."
  },
  {
   "id": "t_chesttube",
   "cat": "tx",
   "name": "Chest tube insertion",
   "v": "incorrect",
   "min": 5,
   "src": [
    "PX"
   ],
   "why": "A chest tube drains air or blood from the pleural space. The fluid here is in the pericardial sac around the heart.",
   "resp": "Wrong space. The compression of the heart is unchanged."
  },
  {
   "id": "t_thoraco",
   "cat": "tx",
   "name": "Thoracentesis",
   "v": "incorrect",
   "min": 3,
   "src": [
    "CS"
   ],
   "why": "Thoracentesis removes fluid or air from the pleural space. Tamponade requires removal of fluid from the pericardial sac.",
   "resp": "Wrong space. The compression of the heart is unchanged."
  },
  {
   "id": "t_pci",
   "cat": "tx",
   "name": "Emergent PCI (percutaneous coronary intervention)",
   "v": "incorrect",
   "delay": true,
   "min": 15,
   "src": [
    "MI",
    "CC"
   ],
   "why": "PCI opens a blocked coronary artery in STEMI. There is no coronary blockage here, and hemodynamic instability is a precaution for catheterization.",
   "resp": "Not indicated. Time has been lost and the compression is unchanged."
  },
  {
   "id": "t_iabp",
   "cat": "tx",
   "name": "Intra-aortic balloon pump (IABP)",
   "v": "incorrect",
   "min": 5,
   "src": [
    "SH"
   ],
   "why": "IABP or LVAD is used for refractory cardiogenic shock. This is obstructive shock, which requires removal of the obstruction.",
   "resp": "Not indicated. The obstruction is unchanged."
  },
  {
   "id": "n_notify",
   "cat": "nursing",
   "name": "Notify the provider / rapid response team immediately (SBAR)",
   "v": "appropriate",
   "key": true,
   "early": true,
   "tier": 1,
   "min": 1,
   "src": [
    "T",
    "TP",
    "SB",
    "SC"
   ],
   "prioWhy": "Cardiac tamponade is life-threatening, so the provider is called immediately.",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "Since tamponade is life-threatening, the provider or rapid response team is notified immediately. Use SBAR: situation, background, assessment (your judgment) and recommendation (what you need).",
   "resp": "Help is on the way. The provider is aware of the situation."
  },
  {
   "id": "n_o2",
   "cat": "nursing",
   "name": "Administer oxygen as ordered",
   "v": "appropriate",
   "key": true,
   "early": true,
   "tier": 2,
   "min": 1,
   "src": [
    "T",
    "VS"
   ],
   "prioWhy": "Oxygen is part of the emergency action steps.",
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "Giving oxygen as ordered is one of the emergency actions, and SpO₂ <95% means supplemental oxygen. Breathing (B) is a physiological priority.",
   "resp": "Oxygen is running as ordered.",
   "reveal": [
    "spo2"
   ]
  },
  {
   "id": "n_monitor",
   "cat": "nursing",
   "name": "Place the patient on a continuous cardiac monitor",
   "v": "appropriate",
   "key": true,
   "early": true,
   "tier": 2,
   "min": 1,
   "src": [
    "T",
    "TP"
   ],
   "prioWhy": "Continuous cardiac monitoring is part of the emergency action steps.",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "Placing the patient on a cardiac monitor is one of the emergency actions. The EKG may show low-voltage QRS or electrical alternans.",
   "resp": "The patient is on continuous cardiac monitoring.",
   "reveal": [
    "hr",
    "ecg"
   ]
  },
  {
   "id": "n_iv",
   "cat": "nursing",
   "name": "Establish IV access",
   "v": "appropriate",
   "key": true,
   "early": true,
   "tier": 2,
   "min": 1,
   "src": [
    "T"
   ],
   "prioWhy": "IV access is part of the emergency action steps and is needed for fluids.",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "Establishing IV access is one of the emergency actions and makes fluid resuscitation before aspiration possible.",
   "resp": "IV access is established."
  },
  {
   "id": "n_position",
   "cat": "nursing",
   "name": "Position semi-recumbent (about 45°) or upright",
   "v": "appropriate",
   "early": true,
   "tier": 2,
   "min": 0.5,
   "src": [
    "T"
   ],
   "prioWhy": "Positioning relieves orthopnea and is the position used for pericardiocentesis.",
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "The patient has orthopnea and a supine position is not recommended. The patient is usually positioned semi-recumbent (about 45°) for pericardiocentesis.",
   "resp": "The patient's breathing is easier in this position."
  },
  {
   "id": "n_prep",
   "cat": "nursing",
   "name": "Prepare the patient and equipment for the provider’s urgent procedure",
   "v": "appropriate",
   "key": true,
   "early": true,
   "tier": 3,
   "min": 2,
   "src": [
    "T",
    "CS"
   ],
   "prioWhy": "Preparation follows notifying the provider and the immediate stabilizing actions.",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Planning"
   },
   "why": "Preparing for emergency pericardiocentesis is the last of the emergency action steps. Prepare to position semi-recumbent, give fluids before aspiration, and keep the patient monitored.",
   "resp": "The team and equipment are ready for emergency pericardiocentesis."
  },
  {
   "id": "n_q_radiate",
   "cat": "nursing",
   "name": "Ask: \"Does the pain radiate?\"",
   "v": "appropriate",
   "early": true,
   "tier": 2,
   "min": 0.5,
   "src": [
    "T"
   ],
   "text": "No — the pain does not radiate to the left arm, jaw, neck, back or shoulder",
   "ref": "Radiation to the left arm, jaw, neck, back or shoulder is more concerning for MI",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Assessment"
   },
   "why": "This is one of the patient-assessment questions: radiating pain to the left arm or jaw is more concerning for MI. Asking it helps separate tamponade from MI.",
   "flag": "Normal"
  },
  {
   "id": "n_q_pain8",
   "cat": "nursing",
   "name": "Ask: \"Is the pain above 8/10?\"",
   "v": "acceptable",
   "early": true,
   "min": 0.5,
   "src": [
    "T"
   ],
   "text": "The patient rates the pain 7 out of 10",
   "ref": "Shows severity but does not clearly differentiate tamponade, MI or PE",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Assessment"
   },
   "why": "Pain above 8/10 shows severity but does not clearly differentiate cardiac tamponade, MI or PE; severe pain occurs with many conditions.",
   "flag": ""
  },
  {
   "id": "n_q_sputum",
   "cat": "nursing",
   "name": "Ask: \"Does your cough produce blood-tinged sputum?\"",
   "v": "appropriate",
   "early": true,
   "tier": 2,
   "min": 0.5,
   "src": [
    "T",
    "PE"
   ],
   "text": "No — the cough is dry, with no blood-tinged sputum",
   "ref": "Blood-tinged sputum points toward PE or a lung cause — not classic tamponade or MI",
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Assessment"
   },
   "why": "Blood-tinged sputum points toward pulmonary embolism or a lung cause rather than tamponade or MI, so this question helps rule PE in or out.",
   "flag": "Normal"
  },
  {
   "id": "n_consent",
   "cat": "nursing",
   "name": "Confirm the provider has obtained informed consent; witness the signature if the patient is alert",
   "v": "acceptable",
   "tier": 3,
   "min": 1,
   "src": [
    "CO"
   ],
   "fw": {
    "abc": "",
    "maslow": "Safety",
    "adpie": "Planning"
   },
   "why": "The provider — not the nurse — obtains consent, and the nurse may witness the signature. In emergencies consent may be implied when the patient is unconscious and no surrogate is available. This must not delay lifesaving care.",
   "resp": "Consent status confirmed with the provider."
  },
  {
   "id": "n_reassess",
   "cat": "nursing",
   "name": "Reassess after the intervention: BP, rhythm, neck veins, heart sounds, breathing, perfusion",
   "v": "appropriate",
   "when": "drained",
   "tier": 4,
   "min": 1,
   "src": [
    "T",
    "NG"
   ],
   "prematureWhy": "There has been no drainage yet. Reassessment of the response comes after the intervention.",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Evaluation",
    "ncjmm": "Evaluate outcomes"
   },
   "why": "The Monitor section lists these findings. After any intervention, compare before and after to decide whether it worked (Evaluate Outcomes).",
   "resp": "Reassessment shows the response to treatment is being tracked."
  },
  {
   "id": "n_reaccum",
   "cat": "nursing",
   "name": "Monitor for return of symptoms after the procedure",
   "v": "appropriate",
   "when": "drained",
   "tier": 4,
   "min": 1,
   "src": [
    "T"
   ],
   "prematureWhy": "Re-accumulation can only be monitored after fluid has been removed.",
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Evaluation",
    "ncjmm": "Evaluate outcomes"
   },
   "why": "After pericardiocentesis, watch for re-accumulation; symptoms can return. A pericardial window may be considered for recurrent tamponade.",
   "resp": "Monitoring for return of symptoms is in place."
  },
  {
   "id": "n_postrosc",
   "cat": "nursing",
   "name": "Post-ROSC care: 12-lead EKG, titrate oxygen to SpO₂ 94–98%, avoid hyperthermia",
   "v": "appropriate",
   "when": "rosc",
   "tier": 4,
   "min": 1,
   "src": [
    "CPR"
   ],
   "prematureWhy": "Post-ROSC care applies only after return of spontaneous circulation.",
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "Post-ROSC care includes a 12-lead EKG, oxygen titration to SpO₂ 94–98% and avoiding hyperthermia, with targeted temperature management if the patient remains unconscious.",
   "resp": "Post-ROSC care is under way."
  },
  {
   "id": "n_code",
   "cat": "nursing",
   "name": "Call a code and start CPR with chest compressions",
   "v": "incorrect",
   "early": true,
   "min": 1,
   "src": [
    "CPR",
    "MI"
   ],
   "why": "If a pulse is present, do not start compressions. This patient has a pulse.",
   "resp": "Not indicated: the patient has a pulse."
  },
  {
   "id": "n_supine",
   "cat": "nursing",
   "name": "Lay the patient flat (supine)",
   "v": "incorrect",
   "early": true,
   "min": 0.5,
   "src": [
    "T"
   ],
   "fx": {
    "symptom": "Worse shortness of breath when lying flat (orthopnea)"
   },
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "A supine position is not recommended: orthopnea means difficulty breathing when lying flat. The Shock Management note's general supine positioning does not apply here; the tamponade note takes priority.",
   "resp": "Incorrect! The patient is more short of breath lying flat."
  },
  {
   "id": "n_wait",
   "cat": "nursing",
   "name": "Wait for the echocardiogram and lab results before notifying the provider",
   "v": "dangerous",
   "early": true,
   "delay": true,
   "min": 8,
   "src": [
    "T",
    "TP",
    "NG"
   ],
   "fx": {
    "stage": 1
   },
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation"
   },
   "why": "Tamponade is life-threatening and requires immediate medical attention, so the provider is called immediately. Unstable plus obvious means act; do not wait for results.",
   "resp": "Incorrect! The delay has let the patient's cardiac output continue to decrease."
  },
  {
   "id": "n_uap",
   "cat": "nursing",
   "name": "Delegate vital signs and monitoring of this patient to a UAP",
   "v": "incorrect",
   "early": true,
   "min": 0.5,
   "src": [
    "DL",
    "SC"
   ],
   "fw": {
    "abc": "",
    "maslow": "Safety",
    "adpie": "Implementation"
   },
   "why": "Unstable patients, assessment and nursing judgment stay with the RN; UAPs may take vital signs only on stable patients. The RN remains accountable for the outcome.",
   "resp": "Incorrect delegation. The RN must monitor and assess an unstable patient."
  },
  {
   "id": "n_lpn",
   "cat": "nursing",
   "name": "Delegate the initial assessment to an LPN/LVN",
   "v": "incorrect",
   "early": true,
   "min": 0.5,
   "src": [
    "DL",
    "SC"
   ],
   "fw": {
    "abc": "",
    "maslow": "Safety",
    "adpie": "Assessment"
   },
   "why": "LPN/LVNs do not perform initial assessments or care for unstable patients; both stay with the RN.",
   "resp": "Incorrect delegation. The initial assessment of an unstable patient is an RN responsibility."
  },
  {
   "id": "n_teach",
   "cat": "nursing",
   "name": "Teach the patient about the condition and recovery now",
   "v": "incorrect",
   "delay": true,
   "min": 5,
   "src": [
    "NG",
    "MS"
   ],
   "fw": {
    "abc": "",
    "maslow": "Self-esteem",
    "adpie": "Implementation"
   },
   "why": "Do not choose teaching while the client is deteriorating: care first. Physiological and safety needs come before psychosocial needs.",
   "resp": "Wrong priority. Time was spent on teaching while the patient is unstable."
  },
  {
   "id": "n_support",
   "cat": "nursing",
   "name": "Provide calm reassurance and emotional support",
   "v": "acceptable",
   "tier": 5,
   "min": 1,
   "src": [
    "MS"
   ],
   "fw": {
    "abc": "",
    "maslow": "Love and belonging",
    "adpie": "Implementation"
   },
   "why": "Psychosocial needs matter and are addressed after physiological needs and safety. Reassurance is best given while carrying out the priority actions.",
   "resp": "The patient is calmer."
  },
  {
   "id": "n_doc",
   "cat": "nursing",
   "name": "Document the findings, interventions and the patient's response",
   "v": "acceptable",
   "tier": 5,
   "min": 1,
   "src": [
    "NG",
    "CO"
   ],
   "fw": {
    "abc": "",
    "maslow": "Safety",
    "adpie": "Evaluation"
   },
   "why": "Documentation is required but is not chosen while the client is deteriorating; it follows care.",
   "resp": "Documentation completed."
  },
  {
   "id": "c_check",
   "cat": "code",
   "group": "cpr",
   "kind": "check",
   "name": "Check responsiveness, breathing and pulse (10 seconds or less)",
   "v": "appropriate",
   "why": "Look, listen and feel for breathing for no more than 10 seconds and check for a pulse. No pulse means start compressions first, then check the rhythm — do not delay compressions to check the rhythm.",
   "min": 0.17,
   "src": [
    "CPR",
    "MI"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Assessment",
    "ncjmm": "Recognize cues"
   },
   "key": true,
   "repeat": true,
   "text": "Unresponsive, not breathing, no pulse — cardiac arrest",
   "flag": "Critical"
  },
  {
   "id": "c_help",
   "cat": "code",
   "group": "cpr",
   "kind": "help",
   "name": "Call a code: activate the emergency response team and bring the defibrillator",
   "v": "appropriate",
   "why": "A life-threatening emergency needs the provider or rapid response team immediately (SBAR). Call for help while compressions are started.",
   "min": 0.17,
   "src": [
    "T",
    "CPR",
    "SB"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "The code team is on its way with the defibrillator."
  },
  {
   "id": "c_comp",
   "cat": "code",
   "group": "cpr",
   "kind": "comp",
   "name": "Start chest compressions",
   "v": "appropriate",
   "why": "C-A-B: compressions come first because oxygenation fails without circulation. Begin within 10 seconds of recognizing the arrest, at least 2 inches (5 cm) deep, 100–120 per minute, with full recoil and interruptions under 10 seconds. Continue even if ribs fracture.",
   "min": 0,
   "src": [
    "CPR",
    "MI"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "key": true,
   "repeat": true,
   "text": "Compressions in progress",
   "resp": "Compressions are continuing. Chest recoil is complete and interruptions are minimal."
  },
  {
   "id": "c_pads",
   "cat": "code",
   "group": "cpr",
   "kind": "pads",
   "name": "Attach the monitor and defibrillator pads",
   "v": "appropriate",
   "why": "AED steps: power on, attach the pads (right clavicle and left lateral chest), then let the device analyze. The pads also allow the rhythm to be assessed.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "The pads are attached and the monitor can analyze the rhythm."
  },
  {
   "id": "c_airway",
   "cat": "code",
   "group": "cpr",
   "kind": "airway",
   "name": "Open the airway and give breaths (30 compressions : 2 breaths)",
   "v": "appropriate",
   "why": "Airway and breathing follow compressions. Use head-tilt chin-lift (jaw thrust if cervical spine injury is suspected), 30:2, each breath over 1 second with visible chest rise. Avoid hyperventilation.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "A",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "The airway is open and chest rise is visible with each breath.",
   "review": "The notes advise avoiding positive-pressure ventilation in tamponade when possible, but the CPR note requires rescue breaths during arrest; the CPR note is followed."
  },
  {
   "id": "c_airway2",
   "cat": "code",
   "group": "cpr",
   "kind": "airway2",
   "name": "Place an advanced airway and give one breath every 6 seconds with continuous compressions",
   "v": "acceptable",
   "why": "With an advanced airway, give 1 breath every 6 seconds with continuous compressions.",
   "min": 1,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "The advanced airway is in place; compressions continue without pauses."
  },
  {
   "id": "c_hyper",
   "cat": "code",
   "group": "cpr",
   "kind": "hyper",
   "name": "Give rapid, forceful breaths to maximize oxygen",
   "v": "incorrect",
   "why": "Avoid hyperventilation: it raises intrathoracic pressure and lowers cardiac output.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "B",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "Incorrect! Cardiac output during CPR has decreased."
  },
  {
   "id": "c_access",
   "cat": "code",
   "group": "cpr",
   "kind": "access",
   "name": "Establish IV/IO access",
   "v": "appropriate",
   "why": "Medications are given IV/IO (epinephrine 1 mg IV/IO), so access is needed.",
   "min": 1,
   "src": [
    "CPR",
    "T"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "IV/IO access is established."
  },
  {
   "id": "c_rhythm",
   "cat": "code",
   "group": "cpr",
   "kind": "rhythm",
   "name": "Pause briefly to analyze the rhythm (about every 2 minutes)",
   "v": "appropriate",
   "why": "The rhythm is reanalyzed every 2 minutes with interruptions under 10 seconds. Shockable (V-fib, pulseless V-tach): defibrillate. Non-shockable (asystole, PEA): CPR, epinephrine and treat the reversible causes.",
   "min": 0.17,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Assessment",
    "ncjmm": "Analyze cues"
   },
   "key": true,
   "repeat": true,
   "flag": "Critical"
  },
  {
   "id": "c_shock",
   "cat": "code",
   "group": "cpr",
   "kind": "shock",
   "name": "Defibrillate (deliver a shock)",
   "v": "incorrect",
   "why": "Defibrillation is for shockable rhythms (V-fib, pulseless V-tach).",
   "min": 0.17,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "repeat": true
  },
  {
   "id": "c_switch",
   "cat": "code",
   "group": "cpr",
   "kind": "switch",
   "name": "Switch compressors",
   "v": "appropriate",
   "why": "Switch compressors every 2 minutes to prevent fatigue.",
   "min": 0.05,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "repeat": true,
   "resp": "A fresh compressor has taken over."
  },
  {
   "id": "c_reassess",
   "cat": "code",
   "group": "cpr",
   "kind": "reassess",
   "name": "Reassess for return of circulation: pulse, breathing, SpO₂, ETCO₂ and blood pressure",
   "v": "appropriate",
   "why": "Signs of ROSC are a palpable pulse, spontaneous breathing, detectable SpO₂, a sudden rise in ETCO₂ above 40 mmHg during CPR, and blood pressure on an arterial line. Reassess after every intervention to see whether it worked.",
   "min": 0.17,
   "src": [
    "CPR",
    "NG"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Evaluation",
    "ncjmm": "Evaluate outcomes"
   },
   "key": true,
   "repeat": true,
   "text": "No pulse, no breathing, no detectable SpO₂ — continue CPR",
   "flag": "Critical"
  },
  {
   "id": "c_epi",
   "cat": "code",
   "group": "drug",
   "kind": "epi",
   "name": "Epinephrine 1 mg IV/IO",
   "v": "appropriate",
   "why": "Epinephrine 1 mg IV/IO every 3–5 minutes is given for all arrest rhythms, including PEA and asystole. It supports resuscitation but does not remove the cause of the arrest.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "key": true,
   "repeat": true,
   "resp": "Epinephrine given. Continue CPR and reassess."
  },
  {
   "id": "c_vaso",
   "cat": "code",
   "group": "drug",
   "kind": "vaso",
   "name": "Vasopressin 40 units IV (single dose)",
   "v": "acceptable",
   "why": "A single 40-unit dose can replace the first or second epinephrine dose.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "Vasopressin given. Continue CPR and reassess."
  },
  {
   "id": "c_amio",
   "cat": "code",
   "group": "drug",
   "kind": "antiarrhythmic",
   "name": "Amiodarone 300 mg IV",
   "v": "incorrect",
   "why": "Amiodarone (300 mg, then 150 mg) is for shockable rhythms (V-fib or pulseless V-tach). This rhythm is not shockable.",
   "min": 0.5,
   "src": [
    "CPR",
    "CM"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "Not indicated for this rhythm. No change in the patient."
  },
  {
   "id": "c_lido",
   "cat": "code",
   "group": "drug",
   "kind": "antiarrhythmic",
   "name": "Lidocaine 1–1.5 mg/kg IV",
   "v": "incorrect",
   "why": "Lidocaine is the alternative to amiodarone for V-fib or V-tach. This rhythm is not shockable.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "Not indicated for this rhythm. No change in the patient."
  },
  {
   "id": "c_atro",
   "cat": "code",
   "group": "drug",
   "kind": "drug",
   "name": "Atropine 1 mg IV",
   "v": "incorrect",
   "why": "Atropine is for symptomatic bradycardia, not for asystole or pulseless arrest.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "Not indicated. No change in the patient."
  },
  {
   "id": "c_bicarb",
   "cat": "code",
   "group": "drug",
   "kind": "drug",
   "name": "Sodium bicarbonate 1 mEq/kg IV",
   "v": "unnecessary",
   "why": "The notes list sodium bicarbonate for pre-existing metabolic acidosis, hyperkalemia or tricyclic overdose. None of these is established here.",
   "min": 0.5,
   "src": [
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Take action"
   },
   "resp": "No benefit. The cause of the arrest is unchanged.",
   "review": "Classification inferred: the notes list bicarbonate for pre-existing acidosis, hyperkalemia or TCA overdose, but also note lactic acidosis in late shock."
  },
  {
   "id": "c_pericent",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Pericardiocentesis",
   "v": "appropriate",
   "why": "In PEA, treat the reversible causes (5 H's and 5 T's): tamponade (cardiac) is one of the T's. Removing the obstruction is the treatment for obstructive shock, and even a small amount of removed fluid can quickly improve cardiac output.",
   "min": 3,
   "src": [
    "CPR",
    "T",
    "SH"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "key": true,
   "fixes": true,
   "resp": "Fluid has been drained from around the heart. Continue CPR and reassess."
  },
  {
   "id": "c_needle",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Needle decompression (2nd intercostal space, midclavicular line)",
   "v": "incorrect",
   "why": "Needle decompression treats tension pneumothorax, a different obstructive cause. It does not address fluid around the heart.",
   "min": 2,
   "src": [
    "SH",
    "PX",
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "resp": "Wrong obstruction. No change in the patient."
  },
  {
   "id": "c_tpa",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Thrombolytic (tPA) for a clot",
   "v": "incorrect",
   "why": "Thrombolytics treat clots (massive PE or STEMI); thrombosis is another reversible cause but is not what is compressing the heart.",
   "min": 3,
   "src": [
    "CPR",
    "CM",
    "PE"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "resp": "Wrong cause. No change in the patient."
  },
  {
   "id": "c_fluid",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Rapid isotonic IV fluid bolus (hypovolemia)",
   "v": "acceptable",
   "why": "Hypovolemia is one of the H's and fluids support circulation, but fluids alone do not remove an obstruction.",
   "min": 1,
   "src": [
    "CPR",
    "SH",
    "IV"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "supportive": true,
   "resp": "Fluids are running. The obstruction is unchanged."
  },
  {
   "id": "c_warm",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Rewarm the patient (hypothermia)",
   "v": "incorrect",
   "why": "Hypothermia is another reversible cause; rewarming does not apply to this patient.",
   "min": 3,
   "src": [
    "CPR",
    "VS"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "resp": "Not indicated. No change in the patient."
  },
  {
   "id": "c_hyperk",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Treat hyperkalemia: IV insulin with dextrose, or calcium gluconate",
   "v": "incorrect",
   "why": "Hypo/hyperkalemia is another reversible cause; these treatments address potassium, which is not the problem here.",
   "min": 2,
   "src": [
    "CPR",
    "IV"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "resp": "Not indicated. No change in the patient."
  },
  {
   "id": "c_pci",
   "cat": "code",
   "group": "cause",
   "kind": "cause",
   "name": "Emergent PCI (coronary thrombosis)",
   "v": "incorrect",
   "why": "PCI opens a blocked coronary artery in STEMI. It is not possible during CPR and does not address fluid around the heart.",
   "min": 6,
   "src": [
    "MI",
    "CC",
    "CPR"
   ],
   "fw": {
    "abc": "C",
    "maslow": "Physiological",
    "adpie": "Implementation",
    "ncjmm": "Generate solutions"
   },
   "resp": "Time has been lost. No change in the patient."
  }
 ],
 "debrief": {
  "condition": "Cardiac tamponade is a life-threatening condition in which fluid or blood accumulates in the pericardial sac. The increased pressure compresses the heart.",
  "pathophysiology": [
   "Fluid or blood accumulates in the pericardial sac and the increased pressure compresses the heart.",
   "The ventricles cannot fill properly, so stroke volume decreases.",
   "Cardiac output falls and obstructive shock follows quickly.",
   "On inspiration the compressed heart has even less room to fill, so systolic pressure drops while diastolic stays about the same — pulsus paradoxus, with a narrowed pulse pressure.",
   "Blood backs up because the heart cannot fill: jugular venous distention. Fluid around the heart muffles the heart sounds."
  ],
  "symptomMeaning": [
   {
    "s": "Sharp chest pain",
    "m": "Pain during expiration or coughing (Cardiac Tamponade note)."
   },
   {
    "s": "Orthopnea",
    "m": "Difficulty breathing when lying flat; a supine position is not recommended."
   },
   {
    "s": "Shortness of breath",
    "m": "Difficulty breathing even at rest or with minimal exertion."
   }
  ],
  "symptomGap": "The notes define these three symptoms but do not explain their mechanism.",
  "expected": [
   "Beck's triad: hypotension, jugular venous distention, muffled or diminished heart tones",
   "Pulsus paradoxus: systolic BP drop >10 mmHg on inspiration; narrowed pulse pressure",
   "Tachycardia; ECG: sinus tachycardia, low-voltage QRS or electrical alternans",
   "Echocardiogram: pericardial effusion with compression of the heart chambers (key test)",
   "Chest X-ray: possible enlarged, water-bottle-shaped heart",
   "Poor perfusion: cool clammy skin, weak pulses, confusion, restlessness, decreased urine output, worsening shock"
  ],
  "avoid": [
   "Diuretics and vasodilators — they lower preload and the heart already cannot fill",
   "Positive-pressure ventilation when possible — it reduces venous return and can drop cardiac output further",
   "A supine position — orthopnea; semi-recumbent about 45° is used for pericardiocentesis"
  ],
  "pearls": [
   "NCLEX: Pulsus paradoxus = breathing in causes systolic BP to drop, making systolic and diastolic closer together (Cardiac Tamponade note).",
   "Obstructive shock: remove the obstruction — fluids or vasopressors alone will not fix it. Tamponade → pericardiocentesis (Shock Management note).",
   "Hydrate before pericardiocentesis: aspiration can cause hypotension (Cardiac Tamponade note).",
   "Radiating pain to the left arm or jaw → think MI; blood-tinged sputum → think PE; muffled heart sounds with JVD and hypotension → think tamponade.",
   "Pericarditis can progress to tamponade: fluid accumulates, compresses the heart and produces Beck's triad (Pericarditis note).",
   "In PEA, treat reversible causes (5 H's and 5 T's): tamponade is one of the T's (CPR note).",
   "Unstable + obvious = act. Do not delay emergency care for documentation or teaching (NGN note).",
   "Always assess the client, not only the monitor (NCLEX Cheat Sheet)."
  ],
  "frameworks": [
   {
    "k": "ABC / CAB",
    "v": "Circulation is the threat (hypotension, poor perfusion), with breathing affected (orthopnea, shortness of breath). In arrest use CAB: compressions first."
   },
   {
    "k": "Maslow",
    "v": "Physiological needs (airway, breathing, circulation, oxygenation) come first; safety is next; reassurance and teaching follow once the patient is stabilized."
   },
   {
    "k": "ADPIE",
    "v": "Assess (Beck's triad, pulsus paradoxus, perfusion) → Diagnose → Plan (prepare for pericardiocentesis) → Implement → Evaluate (reassess after drainage). In an emergency, implementation may come before a full assessment."
   },
   {
    "k": "NCJMM",
    "v": "Recognize cues → Analyze cues → Prioritize hypotheses → Generate solutions → Take action → Evaluate outcomes."
   },
   {
    "k": "Priority rules",
    "v": "Unstable > stable · acute > chronic · unexpected > expected · actual > potential · life-threatening > non-life-threatening."
   },
   {
    "k": "Delegation / scope",
    "v": "Unstable patients, assessments and clinical judgment are RN-only; the RN remains accountable. UAPs and LPNs cannot assess or care for an unstable patient."
   }
  ]
 },
 "gaps": [
  {
   "area": "Patient details",
   "text": "Age and gender are not in your notes. The system generates them at random for each scenario; they do not affect any clinical content."
  },
  {
   "area": "Generated results",
   "text": "On the administrator's instruction, results and numeric vital signs that the notes do not define (for example lactate, ABG, BMP, CBC, coagulation, troponin and BNP values; blood pressure, heart rate, respiratory rate, SpO₂, urine output; answers to the three history questions; the pericardiocentesis fluid findings per scenario) were generated as values consistent with each stage and with the reference ranges in the notes. Please review them."
  },
  {
   "area": "Vital signs requested but not covered",
   "text": "Temperature and central venous pressure are not described for tamponade in the notes, so they are not offered. No vital-sign distractors are defined in the notes."
  },
  {
   "area": "Imaging not covered",
   "text": "CT chest, MRI, abdominal or renal ultrasound, endoscopy and lumbar puncture are not described in the notes and are not offered. CTPA, V/Q scan and catheterization are included as distractors because your PE and cardiac catheterization notes describe them."
  },
  {
   "area": "Medications not covered",
   "text": "Beta-blockers, calcium-channel blockers, morphine, sedatives and other agents have no defined role or effect in tamponade in the notes and are not offered. IV fluid volume, rate and duration of effect are not in the notes."
  },
  {
   "area": "Classification inferences",
   "text": "Troponin, BNP, CK-MB/myoglobin, D-dimer, blood cultures, lipid panel, aspirin, heparin, tPA, norepinephrine and the pericardial window are classified from your notes on other conditions (MI, HF, PE, sepsis, pericarditis). Please confirm each classification."
  },
  {
   "area": "Conflicting notes",
   "text": "The Shock Management note's general positioning (supine, legs elevated) conflicts with the Cardiac Tamponade note (supine not recommended); the tamponade note is followed. The tamponade note lists 'notify provider' first, while the NGN note says to act first if safe; the simulation follows the tamponade note but allows oxygen/monitor/IV before notification without penalty."
  },
  {
   "area": "Symptom mechanism",
   "text": "The notes define the three presenting symptoms but do not explain why each occurs."
  },
  {
   "area": "Simulation settings (not from notes)",
   "text": "Difficulty levels, deterioration pace, time costs, the number of fluid-support minutes, scoring weights and the arrest-and-death rules are simulation settings. The notes say untreated tamponade can lead to severe complications or death, and that PEA is treated with CPR, epinephrine and the reversible cause, but do not give timings."
  },
  {
   "area": "Resuscitation rhythm",
   "text": "The notes describe PEA as the non-shockable rhythm for the arrest and do not say tamponade produces V-fib or pulseless V-tach, so the arrest here is always PEA. Defibrillation is built in and scored correctly when a rhythm is shockable, but it is never indicated for this patient."
  },
  {
   "area": "Resuscitation timing",
   "text": "From your notes: 2-minute cycles and compressor switches, epinephrine every 3–5 minutes, brain damage after about 10 minutes without circulation. Simulation settings not from your notes: ROSC needs the reversible cause treated plus at least 1 minute of CPR, and resuscitation is unsuccessful after 20 minutes. ETCO₂ and ECG values during CPR are not simulated numerically."
  },
  {
   "area": "Symptom difficulty tiers",
   "text": "Every presenting symptom comes from your notes, but which symptoms count as easy, moderate, hard or expert is a simulation setting (the more specific to the condition, the easier). Easy uses the hallmark findings, moderate the classic complaints, hard the less specific signs, expert the non-specific poor-perfusion signs. Three are picked at random from the pool for each scenario. Please confirm the tiers."
  }
 ],
 "arrest": {
  "startRhythm": "PEA",
  "rhythms": {
   "PEA": {
    "label": "Pulseless electrical activity (PEA)",
    "text": "organized electrical activity on the monitor, but no pulse (non-shockable)",
    "shockable": false,
    "src": [
     "CPR"
    ]
   }
  },
  "settings": {
   "cycleMin": 2,
   "earlyCheckMin": 1,
   "epiMinIntervalMin": 3,
   "maxNoFlowMin": 10,
   "minCprBeforeRosc": 1,
   "maxCodeMin": 20
  }
 },
 "presentingByDifficulty": {
  "easy": [
   {
    "text": "Low blood pressure",
    "meaning": "Hypotension is part of Beck's triad. The compressed heart cannot fill, so cardiac output falls.",
    "src": [
     "T",
     "VS"
    ]
   },
   {
    "text": "Distended neck veins",
    "meaning": "Jugular venous distention (Beck's triad): blood backs up because the heart cannot fill properly.",
    "src": [
     "T"
    ]
   },
   {
    "text": "Muffled heart sounds",
    "meaning": "Muffled or diminished heart tones (Beck's triad), caused by fluid around the heart.",
    "src": [
     "T"
    ]
   },
   {
    "text": "Blood pressure that drops when breathing in",
    "meaning": "Pulsus paradoxus: the systolic pressure drops more than 10 mmHg on inspiration while the diastolic stays the same, because the compressed heart has even less room to fill.",
    "src": [
     "T",
     "TP"
    ]
   }
  ],
  "moderate": [
   {
    "text": "Sharp chest pain — pain during expiration or coughing",
    "meaning": "Pain during expiration or coughing (Cardiac Tamponade note).",
    "src": [
     "T",
     "TP"
    ]
   },
   {
    "text": "Difficulty breathing when lying flat",
    "meaning": "Orthopnea: difficulty breathing when lying flat; a supine position is not recommended.",
    "src": [
     "T",
     "TP"
    ]
   },
   {
    "text": "Shortness of breath — even at rest or with minimal exertion",
    "meaning": "Difficulty breathing even at rest or with minimal exertion.",
    "src": [
     "T",
     "TP"
    ]
   },
   {
    "text": "Fast heart rate",
    "meaning": "Tachycardia is listed in the Monitor section. A rate above 100 means less filling time and less cardiac output; it is also the first compensatory sign of shock.",
    "src": [
     "T",
     "VS",
     "SH"
    ]
   }
  ],
  "hard": [
   {
    "text": "Fast heart rate",
    "meaning": "Tachycardia is listed in the Monitor section. A rate above 100 means less filling time and less cardiac output; it is also the first compensatory sign of shock.",
    "src": [
     "T",
     "VS",
     "SH"
    ]
   },
   {
    "text": "Narrow gap between the top and bottom blood pressure numbers",
    "meaning": "A narrow pulse pressure shows decreased cardiac output because the compressed heart cannot fill.",
    "src": [
     "T"
    ]
   },
   {
    "text": "Cool, clammy skin",
    "meaning": "A sign of poor perfusion listed in the Monitor section; it indicates worsening shock.",
    "src": [
     "T",
     "SH"
    ]
   },
   {
    "text": "Weak pulses",
    "meaning": "A sign of poor perfusion listed in the Monitor section.",
    "src": [
     "T"
    ]
   },
   {
    "text": "Shortness of breath — even at rest or with minimal exertion",
    "meaning": "Difficulty breathing even at rest or with minimal exertion.",
    "src": [
     "T",
     "TP"
    ]
   }
  ],
  "expert": [
   {
    "text": "Restlessness",
    "meaning": "A sign of poor perfusion listed in the Monitor section.",
    "src": [
     "T",
     "SH"
    ]
   },
   {
    "text": "Decreased urine output",
    "meaning": "Listed in the Monitor section; the kidneys need adequate perfusion pressure to filter.",
    "src": [
     "T",
     "VS"
    ]
   },
   {
    "text": "Confusion",
    "meaning": "A sign of poor perfusion listed in the Monitor section; the brain needs adequate perfusion.",
    "src": [
     "T",
     "VS"
    ]
   },
   {
    "text": "Weak pulses",
    "meaning": "A sign of poor perfusion listed in the Monitor section.",
    "src": [
     "T"
    ]
   },
   {
    "text": "Cool, clammy skin",
    "meaning": "A sign of poor perfusion listed in the Monitor section; it indicates worsening shock.",
    "src": [
     "T",
     "SH"
    ]
   }
  ]
 }
}$sim$::jsonb)
ON CONFLICT (id) DO UPDATE
  SET title = EXCLUDED.title, organ_system = EXCLUDED.organ_system, content = EXCLUDED.content, updated_at = NOW();
