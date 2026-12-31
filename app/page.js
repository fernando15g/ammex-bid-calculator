"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import PasswordGate from "@/components/PasswordGate";
import { Section, Field, StatCard } from "@/components/ui";
import {
  DEFAULTS,
  computeEstimate,
  computeFlags,
  computeReverse,
  computeSensitivity,
  roundToQuarterCent,
  applyBid,
  SPECIALTY_TYPES,
  newSpecialtyLine,
  computeSpecialtyRollup,
  TRAVEL_DEFAULTS,
  computeTravel,
  suggestHotelNights,
  dailyTripFuel,
  travelPattern,
} from "@/lib/calc";
import { usd, num, pct, cents } from "@/lib/format";
import { checkNewName } from "@/lib/nameMatch";

const FABRICATORS = ["Tyler Reinforcing", "CMC", "Self-Performing"];

export default function Page() {
  return (
    <PasswordGate>
      <Calculator />
    </PasswordGate>
  );
}

const STORAGE_KEY = "ammex_bid_state";
// Who asked us for the number — required before saving (same list as the OS).
const QUOTE_SOURCES = ["GC direct", "Fabricator direct", "Owner direct", "Unknown"];

function Calculator() {
  const [v, setV] = useState({ ...DEFAULTS, ...TRAVEL_DEFAULTS });
  // Backfill any travel defaults missing from stale saved state (localStorage from before these fields existed).
  useEffect(() => {
    setV((s) => {
      const fill = {};
      const d = TRAVEL_DEFAULTS;
      for (const k of ["stayWeeks","hotelTaxPct","hotelNightsBasis","fuelMPG","fuelVehicles","subsistenceRate","travelMarkupPct"]) {
        if (s[k] === undefined || s[k] === null || s[k] === "") fill[k] = d[k];
      }
      if (s.travelMarkupOn === undefined) fill.travelMarkupOn = d.travelMarkupOn;
      if (s.travelAddToBid === undefined) fill.travelAddToBid = d.travelAddToBid;
      if (s.weeksHelperOn === undefined) fill.weeksHelperOn = d.weeksHelperOn;
      if (s.hotelOn === undefined) fill.hotelOn = d.hotelOn;
      if (s.fuelOn === undefined) fill.fuelOn = d.fuelOn;
      if (s.subsistenceOn === undefined) fill.subsistenceOn = d.subsistenceOn;
      return Object.keys(fill).length ? { ...s, ...fill } : s;
    });
  }, []);
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const set = (k) => (val) => {
    if (notionStatus === "saved") setNotionStatus("idle"); // clear confirmation on edit
    setV((s) => ({ ...s, [k]: val }));
  };

  // Load the last saved entries on open (per-device, this browser only).
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) setV({ ...DEFAULTS, ...JSON.parse(saved) });
    } catch {}
    setLoaded(true);
  }, []);

  // Save after every change so the last bid is remembered next time.
  useEffect(() => {
    if (!loaded) return; // don't overwrite saved data before it loads
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
    } catch {}
  }, [v, loaded]);

  // Clear: blank all Project Information, plus weight + productivity only.
  // Everything else (crew, wage, burden, margins, market rate) stays put.
  function clearForNewBid() {
    setV((s) => ({
      ...s,
      projectName: "",
      quoteSource: "",
      client: [],
      cityCounty: "",
      bidDueDate: "",
      submissionDate: "",
      fabricator: [],
      projectType: "Other",
      notes: "",
      weightLb: "",
      outputLbPerMH: "",
      specialtyOn: false,
      specialtyLines: [],
      // reset travel inputs to defaults
      travelOn: false, stayWeeks: 0, weeksHelperOn: true, hotelOn: true, fuelOn: true, subsistenceOn: true, hotelRooms: "", hotelNightlyRate: "", hotelNights: "",
      hotelTaxPct: 0.125, hotelNightsBasis: 5, fuelMiles: "", fuelTrips: "",
      fuelVehicles: 1, fuelMPG: 18, fuelPerGal: "", fuelCostManual: "", subsistenceRate: 4,
      subsistenceInLabor: false, travelMarkupOn: true, travelMarkupPct: 0.12, travelAddToBid: false,
      otOn: false, otPct: 0.10, otHoursPerWeek: 44,
    }));
    setBidOverride("");
  }

  // Guard against blank inputs while typing (treat "" as 0 for math).
  const i = useMemo(() => {
    const n = {};
    for (const k in v) n[k] = v[k] === "" ? 0 : v[k];
    return n;
  }, [v]);

  const e = useMemo(() => computeEstimate(i), [i]);
  const flags = useMemo(() => computeFlags(i, e), [i, e]);
  const rev = useMemo(() => computeReverse(i, e), [i, e]);

  // Sensitivity bid is locked to the recommended bid by default. Typing a number
  // into the override field tests that price instead; clearing it returns to auto.
  const [sensBidOverride, setSensBidOverride] = useState("");
  const lockedCents =
    sensBidOverride === "" || isNaN(Number(sensBidOverride))
      ? e.bidCentsPerLb
      : Number(sensBidOverride);
  const sens = useMemo(() => computeSensitivity(i, lockedCents), [i, lockedCents]);

  // Final bid: auto-round the recommendation to the nearest quarter-cent. An
  // optional override lets the user set a specific final bid; clearing it returns
  // to the rounded recommendation. Cost/inputs stay fixed; outputs follow the
  // active bid (and the active bid is what saves to Notion).
  const [bidOverride, setBidOverride] = useState("");
  const recommendedCents = e.bidCentsPerLb;
  const roundedCents = roundToQuarterCent(recommendedCents);
  const bidOverridden = bidOverride !== "" && !isNaN(Number(bidOverride));
  // Per-cost on/off switches (default on). Off applies as a zero BEFORE computeTravel.
  const hotelOn = v.hotelOn !== false;
  const fuelOn = v.fuelOn !== false;
  const subsistenceOn = v.subsistenceOn !== false;
  // Turning Fuel back on clears a leftover 0 manual total so the mileage math resumes.
  const setFuelOn = (on) => setV((s) => {
    const clearZero = on && s.fuelCostManual !== "" && s.fuelCostManual != null && Number(s.fuelCostManual) === 0;
    return { ...s, fuelOn: on, ...(clearZero ? { fuelCostManual: "" } : {}) };
  });
  // Out-of-town (travel) add-on. Own markup, independent of the labor stack.
  const travel = useMemo(() => {
    const effV = {
      ...v,
      hotelRooms: hotelOn ? v.hotelRooms : 0,
      fuelCostManual: fuelOn ? v.fuelCostManual : 0,
      subsistenceRate: subsistenceOn ? v.subsistenceRate : 0,
    };
    return computeTravel(i, effV, e.crewDays);
  }, [i, v, e.crewDays, hotelOn, fuelOn, subsistenceOn]);
  // Is travel part of the quoted rate? (independent of whether you typed an override)
  const travelInBid = !!v.travelOn && !!v.travelAddToBid;
  const rawTravelCents = travelInBid ? travel.centsPerLb : 0;
  // When travel is in the bid and you TYPE a rate, that typed rate is the ALL-IN price
  // (travel already inside it) -> placement = typed - travel. A recommended rate instead
  // gets travel added on top later. Clamp placement at 0 if a typed all-in is below travel.
  const belowTravel = travelInBid && bidOverridden && Number(bidOverride) < rawTravelCents;
  const activeCents = travelInBid
    ? (bidOverridden ? Math.max(0, Number(bidOverride) - rawTravelCents) : roundedCents)
    : (bidOverridden ? Number(bidOverride) : roundedCents);
  const d = useMemo(() => applyBid(i, e, activeCents), [i, e, activeCents]);
  // When travel turns on fresh, initialize the drive/stay split at 0 stay-weeks
  // (all-drive): hotel nights -> 0, fuel trips -> every workday. Stepper and fields
  // stay editable after. Won't clobber a loaded bid that already has nights.
  useEffect(() => {
    if (v.travelOn && (v.hotelNights === "" || v.hotelNights == null)) {
      setV((s) => {
        if (s.weeksHelperOn) {
          const p = travelPattern(e.crewDays, 0, s.hotelNightsBasis || 5);
          return { ...s, stayWeeks: 0, hotelNights: p.hotelNights, fuelTrips: p.fuelTrips };
        }
        return { ...s, hotelNights: suggestHotelNights(e.crewDays, s.hotelNightsBasis || 5) };
      });
    }
  }, [v.travelOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep Nights & Trips in sync when the job size changes afterward, while the helper is on
  // (pounds, productivity, crew, hours, mobilization -> e.crewDays). Helper off never fires.
  useEffect(() => {
    setV((s) => {
      if (!s.travelOn || !s.weeksHelperOn) return s;
      const p = travelPattern(e.crewDays, s.stayWeeks, s.hotelNightsBasis);
      if (p.stayWeeks === Number(s.stayWeeks) && String(p.hotelNights) === String(s.hotelNights) && String(p.fuelTrips) === String(s.fuelTrips)) return s;
      return { ...s, stayWeeks: p.stayWeeks, hotelNights: p.hotelNights, fuelTrips: p.fuelTrips };
    });
  }, [e.crewDays]); // eslint-disable-line react-hooks/exhaustive-deps
  const dailyFuel = dailyTripFuel(v, e.crewDays);
  // Drive/stay split for the Weeks-staying stepper (derives hotel nights + fuel trips).
  const pat = travelPattern(e.crewDays, v.stayWeeks, v.hotelNightsBasis);
  const applyStayWeeks = (weeks) => {
    const p = travelPattern(e.crewDays, weeks, v.hotelNightsBasis);
    setV((s) => ({ ...s, stayWeeks: p.stayWeeks, hotelNights: p.hotelNights, fuelTrips: p.fuelTrips }));
  };
  const toggleWeeksHelper = (on) => {
    if (on) {
      const p = travelPattern(e.crewDays, v.stayWeeks, v.hotelNightsBasis);
      setV((s) => ({ ...s, weeksHelperOn: true, stayWeeks: p.stayWeeks, hotelNights: p.hotelNights, fuelTrips: p.fuelTrips }));
    } else {
      setV((s) => ({ ...s, weeksHelperOn: false }));
    }
  };
  // One-line recap of the out-of-town estimate, appended to the saved Notes so the
  // OS shows what the stepper decided. Uses actual field values (post-edit) for counts.
  const buildTravelNote = () => {
    if (!v.travelOn) return "";
    const veh = Number(v.fuelVehicles) || 1;
    const trips = Number(v.fuelTrips) || 0;
    const nights = Number(v.hotelNights) || 0;
    const mk = v.travelMarkupOn ? ` (+${pct(v.travelMarkupPct, 0)})` : "";
    const fold = travelFoldsIn ? "in bid" : "separate";
    const head = v.weeksHelperOn
      ? `staying ${pat.stayWeeks} of ${pat.totalWeeks} wks in hotel (${nights} nights) · driving the other ${pat.commuteWeeks} wks (${trips} trips/veh, ${veh} veh)`
      : `manual: ${num(Number(v.hotelRooms) || 0)} rooms × ${nights} nights · ${trips} trips/veh, ${veh} veh`;
    const totalToGC = travelFoldsIn ? bidWithTravel : bidWithTravel + travel.total;
    return `Out-of-town (${v.weeksHelperOn ? "stepper" : "manual"}): ${head}. `
      + `Hotel ${usd(travel.hotelCost)} · Fuel ${usd(travel.fuelCost)} · Subsistence ${usd(travel.subsistenceCost)} · `
      + `Travel total ${usd(travel.total)}${mk} → +${cents(travel.centsPerLb)}/lb, ${fold}. `
      + `Bid to GC: ${usd(totalToGC)} @ ${cents(bidWithTravelCents)}/lb${travelFoldsIn ? ` (${cents(activeCents)} work + ${cents(effTravelCents)} travel = ${cents(bidWithTravelCents)} all-in)` : " (placement; travel billed separately)"}.`;
  };
  const travelFoldsIn = travelInBid; // travel is inside the quoted rate (recommended adds on top; a typed rate is already all-in)
  // Initial open-state for the collapsible travel blocks, captured ONCE when the
  // travel section mounts (v.travelOn). Using refs keeps <details> uncontrolled so
  // the block won't snap shut while you're mid-edit clearing a value.
  const hotelOpen0 = useRef(false);
  const fuelOpen0 = useRef(false);
  const subOpen0 = useRef(false);
  useEffect(() => {
    if (v.travelOn) {
      hotelOpen0.current = travel.hotelCost > 0;
      fuelOpen0.current = travel.fuelCost > 0;
      subOpen0.current = travel.subsistenceCost > 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.travelOn]);
  const travelCents = travelFoldsIn ? rawTravelCents : 0;
  // All-in quoted rate: a TYPED rate is already the all-in (travel inside it); a RECOMMENDED
  // rate gets travel added on top and re-rounded to ¼¢.
  const bidWithTravelCents = !travelFoldsIn
    ? activeCents
    : (bidOverridden ? Number(bidOverride) : roundToQuarterCent(activeCents + travelCents));
  // The cents that actually get SAVED as Bid Rate: the all-in when folding in, else placement.
  const savedBidCents = bidWithTravelCents;
  // Dollar value of the bid at the quoted rate, so hero $ matches the saved Bid Rate.
  const bidWithTravel = travelFoldsIn
    ? (savedBidCents / 100) * i.weightLb
    : d.bid;
  // Travel portion inside the quoted rate (all-in − placement); always sums to the quote.
  const effTravelCents = travelFoldsIn ? (bidWithTravelCents - activeCents) : 0;

  // Specialty scope rollup (labor-only). Rebar side comes from the active bid.
  const sp = useMemo(
    () => computeSpecialtyRollup(v.specialtyOn ? v.specialtyLines : [], i,
      { revenue: d.bid, cost: e.totalCost, hours: e.totalMH }),
    [v.specialtyOn, v.specialtyLines, i, d.bid, e.totalCost, e.totalMH]
  );
  const hasSpecialty = v.specialtyOn && v.specialtyLines.length > 0;

  // Combined (rebar + specialty) OT totals for Notion display on the OS.
  const otPctActive = v.otOn ? (v.otPct || 0) : 0;
  const rebarOTHours = v.otOn ? e.fieldMH * otPctActive : 0;
  const specialtyOTHours = v.otOn && hasSpecialty ? sp.rows.reduce((a, r) => a + (r.hours || 0) * otPctActive, 0) : 0;
  const otHoursTotal = rebarOTHours + specialtyOTHours;
  const specialtyOTPremiumTotal = v.otOn && hasSpecialty ? sp.rows.reduce((a, r) => a + (r.otPremium || 0), 0) : 0;
  const otPremiumTotal = (v.otOn ? e.otPremium : 0) + specialtyOTPremiumTotal;

  const toggleLine = (t) => setV((s) => {
    const has = s.specialtyLines.some((l) => l.type === t);
    return {
      ...s,
      specialtyLines: has
        ? s.specialtyLines.filter((l) => l.type !== t)
        : [...s.specialtyLines, newSpecialtyLine(t)],
    };
  });
  const removeLine = (id) => setV((s) => ({ ...s, specialtyLines: s.specialtyLines.filter((l) => l.id !== id) }));
  const updLine = (id, patch) => setV((s) => ({
    ...s, specialtyLines: s.specialtyLines.map((l) => (l.id === id ? { ...l, ...patch } : l)),
  }));

  const marginTone = d.grossMargin >= i.targetMarginPct ? "good" : "bad";

  // Save the bid's raw inputs as a new row in the Notion Bid Tracker.
  const [notionStatus, setNotionStatus] = useState("idle"); // idle | saving | saved | error
  const [notionMsg, setNotionMsg] = useState("");
  const [saveInfo, setSaveInfo] = useState(null); // { written, errors[] } from the last save (specialty line items)
  const [debugOn, setDebugOn] = useState(false); // set window.__ammexDebug=true then save to see payload

  useEffect(() => { if (typeof window !== "undefined" && window.__ammexDebug) setDebugOn(true); }, []);

  // Live option lists, pulled from Notion so the dropdowns always match.
  const [projectTypeOptions, setProjectTypeOptions] = useState(null); // null = loading
  const [gcOptions, setGcOptions] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = (prop, set) =>
      fetch(`/api/select-options?prop=${encodeURIComponent(prop)}`)
        .then((r) => r.json())
        .then((d) => { if (alive) set(d.ok ? d.options : []); })
        .catch(() => { if (alive) set([]); });
    load("Project Type", setProjectTypeOptions);
    load("GC", setGcOptions);
    return () => { alive = false; };
  }, []);

  async function saveToNotion() {
    setNotionStatus("saving");
    setNotionMsg("");
    setSaveInfo(null);
    try {
      const res = await fetch(`/api/save-to-notion${debugOn ? "?debug=1" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectName: v.projectName,
          quoteSource: v.quoteSource || "",
          estimatedLbs: i.weightLb,
          lbsPerMH: i.outputLbPerMH,
          crewSize: i.crewSize,
          laborRate: i.wageRate,
          bidRatePerLb: Number((savedBidCents / 100).toFixed(4)), // all-in when travel is in the rate (typed rate as-is, or recommended+travel rounded), else placement
          gc: Array.isArray(v.client) ? v.client : (v.client ? [v.client] : []),
          cityCounty: v.cityCounty,
          bidDueDate: v.bidDueDate,
          submissionDate: v.submissionDate,
          // travel add-on
          travelOn: !!v.travelOn,
          // When travel is OFF, write blanks/zeros so Notion never stores phantom travel numbers.
          hotelRooms: v.travelOn ? (hotelOn ? v.hotelRooms : 0) : "",
          hotelNightlyRate: v.travelOn ? v.hotelNightlyRate : "",
          hotelNights: v.travelOn ? v.hotelNights : "",
          hotelTaxPct: v.travelOn ? v.hotelTaxPct : "",
          hotelNightsBasis: v.travelOn ? v.hotelNightsBasis : "",
          fuelMiles: v.travelOn ? v.fuelMiles : "",
          fuelTrips: v.travelOn ? v.fuelTrips : "",
          fuelVehicles: v.travelOn ? v.fuelVehicles : "",
          fuelMPG: v.travelOn ? v.fuelMPG : "",
          fuelPerGal: v.travelOn ? v.fuelPerGal : "",
          fuelCostManual: v.travelOn ? (fuelOn ? v.fuelCostManual : 0) : "",
          subsistenceRate: v.travelOn ? (subsistenceOn ? v.subsistenceRate : 0) : "",
          subsistenceInLabor: v.travelOn ? !!v.subsistenceInLabor : false,
          travelMarkupOn: v.travelOn ? !!v.travelMarkupOn : false,
          travelMarkupPct: v.travelOn ? v.travelMarkupPct : "",
          travelAddToBid: travelFoldsIn, // true whenever travel is in the quoted rate (incl. a typed all-in rate)
          hotelCost: v.travelOn ? Number(travel.hotelCost.toFixed(2)) : 0,
          fuelCost: v.travelOn ? Number(travel.fuelCost.toFixed(2)) : 0,
          subsistenceCost: v.travelOn ? Number(travel.subsistenceCost.toFixed(2)) : 0,
          travelTotal: v.travelOn ? Number(travel.total.toFixed(2)) : 0,
          travelAddOnCents: v.travelOn ? travel.centsPerLb : 0,
          fabricator: v.fabricator,
          projectType: v.projectType,
          notes: [v.notes, buildTravelNote()].filter(Boolean).join("\n\n"),
          // computed from the active bid (what you actually see/save)
          operatingProfit: Number(sp.totalProfit.toFixed(2)),
          operatingMargin: Number(sp.totalMargin.toFixed(4)), // ratio, combined
          fullyLoadedCost: Number(sp.totalCost.toFixed(2)),
          burdenedLaborCost: Number(e.directLabor.toFixed(2)),
          rebarRevenue: Number(d.bid.toFixed(2)), // PURE placement revenue (placement rate × lbs) — no travel
          // Per-line specialty detail for the Line Items DB (lets the OS break down by type).
          specialtyLineItems: hasSpecialty
            ? v.specialtyLines.map((l) => {
                const r = sp.rows.find((x) => x.id === l.id) || {};
                const type = l.type;
                let quantity = 0, unit = "", unitPrice = 0, productivity = "";
                if (type === "PT Building") {
                  quantity = Number(l.lbs) || 0;
                  unit = "PT LBS";
                  unitPrice = (Number(l.rateCentsPerLb) || 0) / 100; // dollars/lb
                  productivity = l.prodLbPerMH === "" ? "" : Number(l.prodLbPerMH);
                } else if (type === "Mesh") {
                  quantity = Number(l.sqft) || 0;
                  unit = "SF";
                  unitPrice = (Number(l.rateCentsPerSqft) || 0) / 100; // dollars/sqft
                  productivity = l.prodSqftPerMH === "" ? "" : Number(l.prodSqftPerMH);
                } else if (type === "PT Bridge") {
                  quantity = Number(l.hours) || 0;
                  unit = "HRS";
                  unitPrice = Number(l.ratePerHour) || 0; // dollars/hr
                  productivity = ""; // no productivity basis for PT Bridge
                }
                return { type, quantity, unit, unitPrice, productivity };
              })
            : [],
          specialtyRevenue: Number(sp.specRevenue.toFixed(2)),
          specialtyCost: Number(sp.specCost.toFixed(2)),
          specialtyHours: Number(sp.specHours.toFixed(2)),
          specialtyTypes: hasSpecialty ? [...new Set(v.specialtyLines.map((l) => l.type))] : [],
          // assumptions used on this bid (ratios for the % ones)
          burdenPct: i.burdenPct,
          toolsPct: i.toolsPct,
          contingencyPct: i.contingencyPct,
          mobilizationHrs: i.mobilizationHrs,
          targetMarginPct: i.targetMarginPct,
          // Overtime — write blanks/zeros when off so historical rows stay comparable.
          otPct: v.otOn ? (v.otPct || 0) : "",
          otCentsPerLb: v.otOn ? e.otCentsPerLb : 0,
          otHoursTotal: v.otOn ? Number(otHoursTotal.toFixed(1)) : 0,
          otPremiumTotal: v.otOn ? Number(otPremiumTotal.toFixed(2)) : 0,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setNotionStatus("saved"); // stays until the next edit (see set())
        const liErrors = Array.isArray(data.lineItemErrors) ? data.lineItemErrors : [];
        setSaveInfo({ written: Number(data.lineItemsWritten) || 0, errors: liErrors });
        if (liErrors.length) console.log("LINE ITEM ERRORS", liErrors);
        if (debugOn && data._debug) { setNotionMsg("DEBUG: " + JSON.stringify(data._debug)); console.log("SAVE DEBUG", data._debug); }
      } else {
        setNotionStatus("error");
        setNotionMsg(data.error || "Save failed.");
      }
    } catch {
      setNotionStatus("error");
      setNotionMsg("Could not reach the server. Try again.");
    }
  }

  function copySummary() {
    const lines = [
      `AMMEX REBAR — BID SUMMARY`,
      v.projectName ? `Project: ${v.projectName}` : null,
      (Array.isArray(v.client) ? v.client.length : v.client) ? `GC: ${Array.isArray(v.client) ? v.client.join(", ") : v.client}` : null,
      v.fabricator && v.fabricator.length ? `Fabricator: ${v.fabricator.join(", ")}` : null,
      v.cityCounty ? `City/County: ${v.cityCounty}` : null,
      v.bidDueDate ? `Bid due: ${v.bidDueDate}` : null,
      v.submissionDate ? `Submitted: ${v.submissionDate}` : null,
      `Project type: ${v.projectType}`,
      ``,
      `Weight: ${num(i.weightLb)} lb (${num(e.weightTons, 2)} tons)`,
      `Productivity: ${num(i.outputLbPerMH)} lb/MH`,
      `Crew: ${num(i.crewSize)} @ ${num(i.hoursPerDay)} hrs/day`,
      `Labor hours: ${num(e.totalMH, 1)} MH (${num(e.crewDays, 1)} crew days)`,
      `Fully-loaded cost: ${usd(e.totalCost)}`,
      ``,
      `FINAL BID: ${usd(d.bid)}`,
      `Bid rate: ${cents(bidWithTravelCents)}/lb${travelFoldsIn ? " all-in (incl. travel)" : `  •  ${usd(d.perTon)}/ton`}`,
      v.travelOn ? `Out-of-town: ${usd(travel.total)} → +${cents(travel.centsPerLb)}/lb${travelFoldsIn ? " (in bid)" : " (not in bid)"}` : null,
      `Operating profit: ${usd(d.grossProfit)}`,
      `Operating margin: ${pct(d.grossMargin)}`,
      v.notes ? `\nNotes: ${v.notes}` : null,
    ].filter(Boolean);
    navigator.clipboard?.writeText(lines.join("\n")).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div className="min-h-screen pb-16">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-line bg-gunmetal">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div>
            <div className="eyebrow text-rebar text-[10px] leading-none">Ammex Rebar Placers</div>
            <div className="font-display text-xl font-bold uppercase leading-tight tracking-wide text-white">Bid Calculator</div>
          </div>
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-eyebrow text-white/50">{bidOverridden ? "Final bid" : "Bid rate"}{travelFoldsIn ? " +travel" : ""}</div>
            <div className="tnum font-display text-2xl font-bold leading-none text-rebarLite">{cents(bidWithTravelCents)}/lb</div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-6">
        {/* 1 — PROJECT INFORMATION */}
        <Section index={1} title="Project Information" subtitle="For organization and reporting — does not affect the math.">
          <div className="flex justify-end px-4 pt-4">
            <button
              onClick={clearForNewBid}
              className="rounded-md border border-line bg-white px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate2 transition hover:border-rebar hover:text-rebar active:translate-y-px"
            >
              Clear for new bid
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
            <Field label="Project name" type="text" value={v.projectName} onChange={set("projectName")} placeholder="e.g. SR-101 Box Culvert" />
            <div className="sm:col-span-2">
              <span id="quote-source-label" className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate2">Quote source <span className="text-rebar">*</span></span>
              <div role="radiogroup" aria-labelledby="quote-source-label" className="grid grid-cols-2 overflow-hidden rounded-md border border-line sm:grid-cols-4">
                {QUOTE_SOURCES.map((q, i) => {
                  const on = v.quoteSource === q;
                  return (
                    <button key={q} type="button" role="radio" aria-checked={on} onClick={() => set("quoteSource")(q)}
                      className={`py-2.5 text-sm ${i ? "border-l border-line" : ""} ${on ? "bg-rebar font-semibold text-white" : "bg-white text-gunmetal hover:text-rebar"}`}>
                      {q}
                    </button>
                  );
                })}
              </div>
              <span className="mt-1 block text-[11px] text-slate2/70">Who asked us for the number. Fabricator or owner direct: the GC can stay empty.</span>
            </div>
            <SearchSelect label="GC" value={v.client} onChange={set("client")} options={gcOptions} multi placeholder="Select GC(s)" addLabel="+ Add new GC" />
            <Field label="City / County" type="text" value={v.cityCounty} onChange={set("cityCounty")} placeholder="e.g. Maricopa County" />
            <Field label="Bid due date" type="date" value={v.bidDueDate} onChange={set("bidDueDate")} />
            <Field label="Submission date" type="date" value={v.submissionDate} onChange={set("submissionDate")} />
            <SearchSelect label="Project type" value={v.projectType} onChange={set("projectType")} options={projectTypeOptions} placeholder="Select a type" addLabel="+ Add new type" />
            <div className="sm:col-span-2">
              <FabricatorPicker value={v.fabricator} onChange={set("fabricator")} />
            </div>
            <div className="sm:col-span-2">
              <Field label="Notes" textarea value={v.notes} onChange={set("notes")} placeholder="Access, phasing, congestion, deck height, night work…" />
            </div>
          </div>
        </Section>

        {/* 2 — ASSUMPTIONS & INPUTS */}
        <Section index={2} title="Assumptions & Inputs" subtitle="You control every assumption. The calculator only does the math.">
          <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-3 lg:grid-cols-4">
            <Field label="Total rebar weight" value={v.weightLb} onChange={set("weightLb")} step="any" suffix="lb" hint={`${num(e.weightTons, 2)} tons`} />
            <Field label="Productivity" value={v.outputLbPerMH} onChange={set("outputLbPerMH")} step="any" suffix="lb/MH" hint="Lbs placed per man-hour" />
            <Field label="Crew size" value={v.crewSize} onChange={set("crewSize")} step="any" suffix="ppl" />
            <Field label="Hours per day" value={v.hoursPerDay} onChange={set("hoursPerDay")} step="any" suffix="hrs" />
            <Field label="Mobilization / setup" value={v.mobilizationHrs} onChange={set("mobilizationHrs")} step="any" suffix="hrs" />
            <Field label="Base wage rate" value={v.wageRate} onChange={set("wageRate")} step="any" prefix="$" suffix="/hr" />
            <Field
              label="Burden, Field & Company Overhead %"
              value={pctIn(v.burdenPct)}
              onChange={(x) => set("burdenPct")(pctOut(x))}
              step="any"
              suffix="%"
              hint="Payroll tax, comp, insurance, tools/vehicle allocation, misc field OH"
            />
            <Field label="Small tools / consumables %" value={pctIn(v.toolsPct)} onChange={(x) => set("toolsPct")(pctOut(x))} step="any" suffix="%" />
            <Field label="Contingency %" value={pctIn(v.contingencyPct)} onChange={(x) => set("contingencyPct")(pctOut(x))} step="any" suffix="%" />
            <Field label="Target margin %" value={pctIn(v.targetMarginPct)} onChange={(x) => set("targetMarginPct")(pctOut(x))} step="any" suffix="%" />
          </div>

          {/* Overtime */}
          <div className="border-t border-line px-4 py-3">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input type="checkbox" checked={!!v.otOn} onChange={(ev) => set("otOn")(ev.target.checked)} className="h-4 w-4 accent-rebar" />
              <span className="text-sm font-semibold text-gunmetal">Anticipate overtime on this bid</span>
            </label>
            {v.otOn && (
              <div className="mt-3 space-y-2.5">
                {/* Hours per week is the primary input -> derives OT % */}
                <div className="flex items-center gap-2.5">
                  <label className="w-40 text-[11px] font-semibold uppercase tracking-wide text-slate2">Planned hrs/week per person</label>
                  <input
                    type="number" min="40" step="any" inputMode="decimal"
                    value={v.otHoursPerWeek}
                    onChange={(ev) => {
                      const hrs = ev.target.value;
                      set("otHoursPerWeek")(hrs);
                      const h = Number(hrs);
                      if (h >= 40 && h > 0) set("otPct")(Math.round(((h - 40) / h) * 1000) / 1000);
                    }}
                    className="w-24 rounded-md border border-line bg-white px-3 py-2 text-sm tnum text-gunmetal outline-none focus:border-rebar"
                  />
                  <span className="text-[12px] text-slate2">= <span className="tnum font-semibold text-gunmetal">{Math.round((v.otPct || 0) * 100)}%</span> OT</span>
                </div>
                {/* Optional: set OT % directly, tucked away so it can't fight the hrs input */}
                <details>
                  <summary className="cursor-pointer text-[11px] font-semibold text-slate2/70 hover:text-rebar">Set OT % directly instead</summary>
                  <div className="mt-2 flex items-center gap-2.5">
                    <input
                      type="number" min="0" max="60" step="any" inputMode="decimal"
                      value={Math.round((v.otPct || 0) * 1000) / 10}
                      onChange={(ev) => {
                        const p = ev.target.value === "" ? 0 : Number(ev.target.value) / 100;
                        set("otPct")(p);
                        set("otHoursPerWeek")(p > 0 && p < 1 ? Math.round((40 / (1 - p)) * 10) / 10 : v.otHoursPerWeek);
                      }}
                      className="w-24 rounded-md border border-line bg-white px-3 py-2 text-sm tnum text-gunmetal outline-none focus:border-rebar"
                    />
                    <span className="text-[12px] text-slate2/60">% OT ≈ {(40 / (1 - Math.min(v.otPct || 0, 0.99))).toFixed(0)} hrs/week</span>
                  </div>
                </details>
                {/* Output */}
                <div className="pt-1 text-[12px] text-slate2">
                  Adds <span className="tnum font-semibold text-rebar">+{cents(e.otCentsPerLb)}/lb</span> to the bid
                  <span className="text-slate2/60"> · OT premium {usd(e.otPremium)}</span>
                </div>
                <p className="text-[11px] leading-snug text-slate2/70">
                  ≈ <span className="tnum font-semibold text-gunmetal">{num(e.fieldMH * (v.otPct || 0), 0)}</span> OT hours across the job
                  ({num((e.fieldMH * (v.otPct || 0)) / (Number(i.crewSize) || 1), 0)} per person on a {num(i.crewSize,0)}-man crew).
                  Same field hours — a share worked at time-and-a-half. Only the premium (the extra half) is added to cost.
                </p>
              </div>
            )}
          </div>

          {flags.length > 0 && (
            <div className="border-t border-line px-4 py-3">
              <div className="mb-2 text-[10px] font-semibold uppercase tracking-eyebrow text-warn">Review flags</div>
              <ul className="space-y-1.5">
                {flags.map((f, idx) => (
                  <li key={idx} className="flex gap-2 text-sm text-gunmetal">
                    <span className="mt-0.5 text-warn">▲</span>
                    <span>
                      <span className="font-semibold">{f.label}.</span> <span className="text-slate2">{f.note}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Section>

        {/* 3 — OUT-OF-TOWN COSTS */}
        <Section index={3} title="Out-of-Town Costs" subtitle="Hotel, fuel, and subsistence for remote jobs. Carries its own markup and folds into the bid as a ¢/lb add-on — separate from placement margin.">
          <div className="flex items-center gap-2.5 px-4 py-3">
            <input type="checkbox" checked={!!v.travelOn} onChange={(ev) => set("travelOn")(ev.target.checked)} className="h-4 w-4 accent-rebar" />
            <span className="text-sm font-semibold text-gunmetal">Add out-of-town costs to this bid</span>
          </div>

          {v.travelOn && (
            <div className="space-y-5 border-t border-line p-4">
              {/* TRAVEL PATTERN — how many weeks the crew sleeps on-site vs. drives up daily */}
              <div className="rounded-lg border border-line bg-white/60 p-3">
                <div className="flex items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input type="checkbox" checked={!!v.weeksHelperOn} onChange={(ev) => toggleWeeksHelper(ev.target.checked)} className="h-4 w-4 accent-rebar" />
                    <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-slate2">Weeks staying overnight</span>
                  </label>
                  {v.weeksHelperOn && (
                    <div className="flex items-center gap-2">
                      <button type="button" aria-label="Fewer stay weeks"
                        onClick={() => applyStayWeeks(Number(v.stayWeeks || 0) - 1)}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-white text-base font-semibold text-slate2 hover:border-rebar hover:text-rebar">−</button>
                      <span className="tnum w-6 text-center text-sm font-bold text-gunmetal">{pat.stayWeeks}</span>
                      <button type="button" aria-label="More stay weeks"
                        onClick={() => applyStayWeeks(Number(v.stayWeeks || 0) + 1)}
                        className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-white text-base font-semibold text-slate2 hover:border-rebar hover:text-rebar">+</button>
                    </div>
                  )}
                </div>
                {v.weeksHelperOn ? (
                  <p className="mt-2 text-[11px] leading-snug text-slate2/80">
                    Staying <b className="text-gunmetal">{pat.stayWeeks}</b> of {pat.totalWeeks} weeks → <b className="text-gunmetal">{pat.hotelNights}</b> hotel nights · <b className="text-gunmetal">{pat.fuelTrips}</b> trips/vehicle. Driving the other {pat.commuteWeeks}. Sets Nights and Trips below — both still editable.
                  </p>
                ) : (
                  <p className="mt-2 text-[11px] leading-snug text-slate2/70">Helper off — set Nights and Fuel Trips by hand below.</p>
                )}
              </div>

              {/* HOTEL */}
              <details key={`hotel-${v.travelOn}`} ref={(el)=>{ if(el && el.dataset.init!=="1"){ el.open = hotelOpen0.current; el.dataset.init="1"; } }} className="group">
                <summary className="flex cursor-pointer items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-slate2 group-hover:text-rebar">Hotel</span>
                  <span className="flex items-center gap-2">
                    <span className="text-[11px] text-slate2">{!hotelOn ? "$0 · off" : travel.hotelCost > 0 ? usd(travel.hotelCost) : "—"}</span>
                    <label onClick={(ev) => ev.stopPropagation()} className="flex cursor-pointer items-center gap-1 text-[10px] uppercase tracking-wide text-slate2/70">
                      <input type="checkbox" checked={hotelOn} onChange={(ev) => set("hotelOn")(ev.target.checked)} className="h-3.5 w-3.5 accent-rebar" />on
                    </label>
                  </span>
                </summary>
                <div className={`mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 ${hotelOn ? "" : "opacity-50 pointer-events-none"}`}>
                  <Field label="Rooms" value={v.hotelRooms} step="any" onChange={set("hotelRooms")} />
                  <Field label="Nightly rate" value={v.hotelNightlyRate} step="any" prefix="$" onChange={set("hotelNightlyRate")} />
                  <Field label="Nights" value={v.hotelNights} step="any" onChange={set("hotelNights")}
                    hint={v.weeksHelperOn ? `${pat.stayWeeks} stay-wks × ${Number(v.hotelNightsBasis)===7?7:5} = ${pat.hotelNights} nights` : `Suggested ${travel.suggestedNights} on a ${v.hotelNightsBasis}-day week`} />
                  <Field label="Hotel tax %" value={pctIn(v.hotelTaxPct)} step="any" suffix="%"
                    onChange={(x) => set("hotelTaxPct")(pctOut(x))} />
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate2">Week basis</span>
                    <div className="flex gap-1.5">
                      {[5, 7].map((b) => (
                        <button key={b} type="button"
                          onClick={() => { set("hotelNightsBasis")(b); set("hotelNights")(v.weeksHelperOn ? travelPattern(e.crewDays, v.stayWeeks, b).hotelNights : suggestHotelNights(e.crewDays, b)); }}
                          className={`flex-1 rounded-md border px-2 py-2.5 text-[11px] font-semibold uppercase tracking-wide transition ${
                            Number(v.hotelNightsBasis) === b ? "border-rebar bg-rebar text-white" : "border-line bg-white text-slate2 hover:border-rebar"
                          }`}>
                          {b}-day
                        </button>
                      ))}
                    </div>
                  </label>
                </div>
              </details>

              {/* FUEL */}
              <details key={`fuel-${v.travelOn}`} ref={(el)=>{ if(el && el.dataset.init!=="1"){ el.open = fuelOpen0.current; el.dataset.init="1"; } }} className="group border-t border-line pt-4">
                <summary className="flex cursor-pointer items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-slate2 group-hover:text-rebar">Fuel</span>
                  <span className="flex items-center gap-2">
                    <span className="text-[11px] text-slate2">{!fuelOn ? "$0 · off" : travel.fuelCost > 0 ? usd(travel.fuelCost) : "—"}</span>
                    <label onClick={(ev) => ev.stopPropagation()} className="flex cursor-pointer items-center gap-1 text-[10px] uppercase tracking-wide text-slate2/70">
                      <input type="checkbox" checked={fuelOn} onChange={(ev) => setFuelOn(ev.target.checked)} className="h-3.5 w-3.5 accent-rebar" />on
                    </label>
                  </span>
                </summary>
                <div className={`mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 ${fuelOn ? "" : "opacity-50 pointer-events-none"}`}>
                  <Field label="Round-trip mi" value={v.fuelMiles} step="any" onChange={set("fuelMiles")} />
                  <div>
                    <Field label="Trips" value={v.fuelTrips} step="any" onChange={set("fuelTrips")} />
                    <span className="mt-1 block text-[11px] leading-snug text-slate2/70">
                      {dailyFuel.cost != null
                        ? <>Daily: {dailyFuel.trips} trips/vehicle ≈ <span className="tnum">{usd(dailyFuel.cost)}</span></>
                        : <>Daily ≈ {dailyFuel.trips} trips/vehicle (add mi/MPG/$)</>}
                    </span>
                  </div>
                  <Field label="Vehicles" value={v.fuelVehicles} step="1" onChange={set("fuelVehicles")} hint="Trucks making the trip; trips above are per vehicle" />
                  <Field label="MPG" value={v.fuelMPG} step="any" onChange={set("fuelMPG")} />
                  <Field label="$ / gallon" value={v.fuelPerGal} step="any" prefix="$" onChange={set("fuelPerGal")} />
                </div>
                <div className={`mt-1.5 text-[11px] text-slate2 ${fuelOn ? "" : "opacity-50"}`}>
                  Fuel cost: <span className="tnum font-semibold text-gunmetal">{usd(travel.fuelCost)}</span>
                  {v.fuelCostManual === "" || v.fuelCostManual == null
                    ? <span className="text-slate2/70"> (from mileage)</span>
                    : <span className="text-slate2/70"> (entered directly — overrides mileage)</span>}
                </div>
                {/* Optional: type a total directly, tucked at the bottom */}
                <details className={`mt-2 ${fuelOn ? "" : "opacity-50 pointer-events-none"}`}>
                  <summary className="cursor-pointer text-[11px] font-semibold text-slate2/70 hover:text-rebar">Enter a fuel total directly instead</summary>
                  <div className="mt-2 w-full sm:w-48">
                    <Field label="Total fuel (direct)" value={v.fuelCostManual} step="any" prefix="$"
                      onChange={set("fuelCostManual")} hint="Overrides the mileage calc. Clear to go back to mileage." />
                  </div>
                </details>
              </details>

              {/* SUBSISTENCE */}
              <details key={`sub-${v.travelOn}`} ref={(el)=>{ if(el && el.dataset.init!=="1"){ el.open = subOpen0.current; el.dataset.init="1"; } }} className="group border-t border-line pt-4">
                <summary className="flex cursor-pointer items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-slate2 group-hover:text-rebar">Subsistence</span>
                  <span className="flex items-center gap-2">
                    <span className="text-[11px] text-slate2">{!subsistenceOn ? "$0 · off" : travel.subsistenceCost > 0 ? usd(travel.subsistenceCost) : "—"}</span>
                    <label onClick={(ev) => ev.stopPropagation()} className="flex cursor-pointer items-center gap-1 text-[10px] uppercase tracking-wide text-slate2/70">
                      <input type="checkbox" checked={subsistenceOn} onChange={(ev) => set("subsistenceOn")(ev.target.checked)} className="h-3.5 w-3.5 accent-rebar" />on
                    </label>
                  </span>
                </summary>
                <div className={`mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 ${subsistenceOn ? "" : "opacity-50 pointer-events-none"}`}>
                  <Field label="Total man-hours" value={num(e.totalMH, 0)} readOnly hint="On-site hours, auto from the estimate" />
                  <Field label="Rate / worker / hour" value={v.subsistenceRate} step="any" prefix="$" onChange={set("subsistenceRate")} />
                </div>
                <label className={`mt-2 flex cursor-pointer items-center gap-2 text-[12px] text-slate2 ${subsistenceOn ? "" : "opacity-50 pointer-events-none"}`}>
                  <input type="checkbox" checked={!!v.subsistenceInLabor} onChange={(ev) => set("subsistenceInLabor")(ev.target.checked)} className="h-3.5 w-3.5 accent-rebar" />
                  Subsistence already included in labor rate (sets to $0)
                </label>
              </details>

              {/* MARKUP */}
              <div className="border-t border-line pt-4">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-gunmetal">
                    <input type="checkbox" checked={!!v.travelMarkupOn} onChange={(ev) => set("travelMarkupOn")(ev.target.checked)} className="h-4 w-4 accent-rebar" />
                    Apply travel markup
                  </label>
                  {v.travelMarkupOn && (
                    <div className="w-28">
                      <Field label="" value={pctIn(v.travelMarkupPct)} step="any" suffix="%"
                        onChange={(x) => set("travelMarkupPct")(pctOut(x))} />
                    </div>
                  )}
                  <span className="text-[11px] text-slate2/70">Premium on travel only — not placement margin.</span>
                </div>
              </div>

              {/* TRAVEL SUMMARY */}
              <div className="rounded-md border border-rebar/30 bg-rebar/[0.06] p-4">
                <div className="grid grid-cols-2 gap-y-1.5 text-sm sm:grid-cols-4">
                  <div><div className="text-[10px] uppercase tracking-eyebrow text-slate2">Hotel</div><div className="tnum font-semibold">{usd(travel.hotelCost)}</div></div>
                  <div><div className="text-[10px] uppercase tracking-eyebrow text-slate2">Fuel</div><div className="tnum font-semibold">{usd(travel.fuelCost)}</div></div>
                  <div><div className="text-[10px] uppercase tracking-eyebrow text-slate2">Subsistence</div><div className="tnum font-semibold">{usd(travel.subsistenceCost)}</div></div>
                  <div><div className="text-[10px] uppercase tracking-eyebrow text-slate2">Total{v.travelMarkupOn ? ` (+${pct(travel.markupPct)})` : ""}</div><div className="tnum font-semibold">{usd(travel.total)}</div></div>
                </div>
                <div className="mt-3 flex items-baseline justify-between border-t border-rebar/20 pt-3">
                  <span className="text-[11px] font-semibold uppercase tracking-eyebrow text-slate2">Travel Add-On</span>
                  <span className="tnum font-display text-3xl font-bold text-rebar">+{cents(travel.centsPerLb)}/lb</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-rebar/20 pt-3">
                  <button
                    type="button"
                    onClick={() => set("travelAddToBid")(!v.travelAddToBid)}
                    className={`rounded-md border px-3 py-2 text-[11px] font-semibold uppercase tracking-wide transition active:translate-y-px ${
                      v.travelAddToBid ? "border-rebar bg-rebar text-white" : "border-line bg-white text-slate2 hover:border-rebar hover:text-rebar"
                    }`}
                  >
                    {v.travelAddToBid ? "✓ Added to bid rate" : "Add to bid rate"}
                  </button>
                  <span className="tnum text-[12px] text-slate2">
                    {travelFoldsIn
                      ? <><span className="font-semibold text-gunmetal">{cents(activeCents)} work + {cents(effTravelCents)} travel = {cents(bidWithTravelCents)}/lb all-in</span></>
                      : <>Not in bid rate — placement stays {cents(activeCents)}/lb</>}
                  </span>
                </div>
                <div className="mt-3 rounded-lg border border-submit bg-submitLite px-3 py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="eyebrow text-[10px] text-submit">Bid to the GC — what you submit</span>
                    <span className="tnum text-sm font-bold text-submit">{cents(bidWithTravelCents)}/lb</span>
                  </div>
                  <div className="mt-1 tnum text-[12px] text-submit/80">
                    {travelFoldsIn
                      ? <>{usd(bidWithTravel)} total · includes +{cents(effTravelCents)}/lb out-of-town</>
                      : <>{usd(bidWithTravel)} placement + {usd(travel.total)} out-of-town billed separately = <span className="font-semibold">{usd(bidWithTravel + travel.total)}</span> to the GC</>}
                  </div>
                </div>
                <p className="mt-2 text-[11px] leading-snug text-slate2/70">
                  Operating margin stays a pure placement figure — travel is a separately-marked-up pass-through and is tracked in its own columns, not blended into margin.
                </p>
              </div>
            </div>
          )}
        </Section>

        {/* 4 — SPECIALTY SCOPE */}
        <Section index={4} title="Specialty Scope" subtitle="PT and mesh, priced labor-only on the same cost stack as rebar. Material is not included here.">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <label className="flex cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                checked={!!v.specialtyOn}
                onChange={(ev) => set("specialtyOn")(ev.target.checked)}
                className="h-4 w-4 accent-rebar"
              />
              <span className="text-sm font-semibold text-gunmetal">Add specialty scope to this bid</span>
            </label>
            {v.specialtyOn && (
              <div className="flex flex-wrap gap-1.5">
                {SPECIALTY_TYPES.map((t) => {
                  const on = v.specialtyLines.some((l) => l.type === t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleLine(t)}
                      className={`rounded-md border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide transition active:translate-y-px ${
                        on
                          ? "border-rebar bg-rebar text-white"
                          : "border-line bg-white text-slate2 hover:border-rebar hover:text-rebar"
                      }`}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {v.specialtyOn && (
            <div className="border-t border-line p-4">
              {v.specialtyLines.length === 0 ? (
                <p className="text-sm text-slate2/70">Add a line above to price PT or mesh alongside the rebar.</p>
              ) : (
                <div className="space-y-3">
                  {v.specialtyLines.map((l) => {
                    const r = sp.rows.find((x) => x.id === l.id) || {};
                    return (
                      <div key={l.id} className="rounded-md border border-line bg-white p-3.5">
                        <div className="mb-3 flex items-center justify-between">
                          <span className="rounded bg-rebar/[0.10] px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-rebar">{l.type}</span>
                          <button type="button" onClick={() => removeLine(l.id)} className="text-[11px] font-semibold uppercase tracking-wide text-slate2/50 hover:text-bad">Remove</button>
                        </div>

                        <div
                          className={`grid gap-3 ${
                            l.type === "PT Bridge"
                              ? "grid-cols-1 sm:grid-cols-2"
                              : l.type === "Mesh"
                              ? "grid-cols-2 sm:grid-cols-3"
                              : "grid-cols-2 sm:grid-cols-4"
                          }`}
                        >
                          {l.type === "PT Building" && (
                            <>
                              <Field label="Tons" value={l.tons} step="any" suffix="tn"
                                onChange={(x) => updLine(l.id, { tons: x, lbs: x === "" ? "" : Number(x) * 2000 })} />
                              <Field label="Pounds" value={l.lbs} step="any" suffix="lb"
                                onChange={(x) => updLine(l.id, { lbs: x, tons: x === "" ? "" : Number(x) / 2000 })} />
                              <Field label="Productivity" value={l.prodLbPerMH} step="any" suffix="lb/MH"
                                onChange={(x) => updLine(l.id, { prodLbPerMH: x })} />
                              <Field label="Your rate" value={l.rateCentsPerLb} step="any" suffix="¢/lb"
                                placeholder={r.recommendedRate ? r.recommendedRate.toFixed(2) : ""}
                                hint={r.recommendedRate ? `Recommended ${cents(r.recommendedRate)}/lb` : "Enter productivity for a recommendation"}
                                onChange={(x) => updLine(l.id, { rateCentsPerLb: x })} />
                            </>
                          )}
                          {l.type === "PT Bridge" && (
                            <>
                              <Field label="Hours (from fabricator)" value={l.hours} step="any" suffix="hrs"
                                onChange={(x) => updLine(l.id, { hours: x })} />
                              <Field label="Your rate" value={l.ratePerHour} step="any" prefix="$" suffix="/hr"
                                placeholder={r.recommendedRate ? r.recommendedRate.toFixed(2) : ""}
                                hint={r.recommendedRate ? `Recommended ${usd(r.recommendedRate, 2)}/hr` : ""}
                                onChange={(x) => updLine(l.id, { ratePerHour: x })} />
                              <Field label="Feet (optional)" value={l.feet} step="any" suffix="ft"
                                hint="For cross-checking only"
                                onChange={(x) => updLine(l.id, { feet: x })} />
                              <Field label="Productivity (optional)" value={l.prodFtPerMH} step="any" suffix="ft/MH"
                                hint="Fill in once you know your rate"
                                onChange={(x) => updLine(l.id, { prodFtPerMH: x })} />
                            </>
                          )}
                          {l.type === "Mesh" && (
                            <>
                              <Field label="Square feet" value={l.sqft} step="any" suffix="sqft"
                                onChange={(x) => updLine(l.id, { sqft: x })} />
                              <Field label="Productivity (optional)" value={l.prodSqftPerMH} step="any" suffix="sqft/MH"
                                hint="Blank = revenue only, no cost basis"
                                onChange={(x) => updLine(l.id, { prodSqftPerMH: x })} />
                              <Field label="Your rate" value={l.rateCentsPerSqft} step="any" suffix="¢/sqft"
                                placeholder={r.recommendedRate ? r.recommendedRate.toFixed(2) : ""}
                                hint={r.recommendedRate ? `Recommended ${cents(r.recommendedRate)}/sqft` : "Enter productivity for a recommendation"}
                                onChange={(x) => updLine(l.id, { rateCentsPerSqft: x })} />
                            </>
                          )}
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line pt-2.5 text-[11px] text-slate2">
                          <span className="tnum">{r.qtyLabel}</span>
                          {r.hasCostBasis ? (
                            <>
                              <span className="tnum">{num(r.hours, 1)} MH</span>
                              {r.impliedHours != null && (
                                <span className={`tnum ${r.impliedHours < r.hours ? "text-good" : "text-warn"}`}>
                                  your pace ≈ {num(r.impliedHours, 1)} MH
                                </span>
                              )}
                              <span className="tnum">cost {usd(r.cost)}</span>
                              <span className="tnum">revenue {usd(r.revenue)}</span>
                              <span className={`tnum font-semibold ${r.margin >= i.targetMarginPct ? "text-good" : "text-warn"}`}>
                                {pct(r.margin)} margin
                              </span>
                              {v.otOn && r.otPremium > 0 && (
                                <span className="w-full text-[11px] leading-snug text-rebar">
                                  ▲ Includes {usd(r.otPremium)} overtime ({Math.round((v.otPct || 0) * 100)}%) — margin reflects the OT cost; raise your rate a few cents to recover it.
                                </span>
                              )}
                            </>
                          ) : (
                            <>
                              <span className="tnum">revenue {usd(r.revenue)}</span>
                              <span className="font-semibold text-warn">▲ no cost basis — add productivity</span>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Rebar vs specialty vs combined */}
              {v.specialtyLines.length > 0 && (
                <div className="mt-4 overflow-x-auto rounded-md border border-line bg-white">
                  <table className="tnum w-full min-w-[420px] border-collapse text-right text-sm">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-eyebrow text-slate2">
                        <th className="px-3 py-2 text-left font-semibold">Scope</th>
                        <th className="px-3 py-2 font-semibold">Hours</th>
                        <th className="px-3 py-2 font-semibold">Cost</th>
                        <th className="px-3 py-2 font-semibold">Revenue</th>
                        <th className="px-3 py-2 font-semibold">Op. profit</th>
                        <th className="px-3 py-2 font-semibold">Margin</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-t border-line">
                        <td className="px-3 py-2.5 text-left font-semibold text-gunmetal">Rebar</td>
                        <td className="px-3 py-2.5 text-slate2">{num(e.totalMH, 1)}</td>
                        <td className="px-3 py-2.5">{usd(e.totalCost)}</td>
                        <td className="px-3 py-2.5">{usd(d.bid)}</td>
                        <td className="px-3 py-2.5">{usd(d.grossProfit)}</td>
                        <td className="px-3 py-2.5">{pct(d.grossMargin)}</td>
                      </tr>
                      {sp.rows.map((r) => (
                        <tr key={r.id} className="border-t border-line">
                          <td className="px-3 py-2.5 text-left font-semibold text-gunmetal">
                            {r.type}
                            {!r.hasCostBasis && <span className="ml-1 text-[10px] font-normal text-warn">▲ no cost basis</span>}
                          </td>
                          <td className="px-3 py-2.5 text-slate2">{r.hours != null ? num(r.hours, 1) : "—"}</td>
                          <td className="px-3 py-2.5">{r.hasCostBasis ? usd(r.cost) : "—"}</td>
                          <td className="px-3 py-2.5">{r.revenue != null ? usd(r.revenue) : "—"}</td>
                          <td className="px-3 py-2.5">{r.profit != null ? usd(r.profit) : "—"}</td>
                          <td className="px-3 py-2.5">{r.hasCostBasis && r.revenue > 0 ? pct(r.margin) : "—"}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-gunmetal/20 bg-rebar/[0.06]">
                        <td className="px-3 py-2.5 text-left font-display font-semibold text-rebar">Combined</td>
                        <td className="px-3 py-2.5 font-semibold">{num(sp.totalHours, 1)}</td>
                        <td className="px-3 py-2.5 font-semibold">{usd(sp.totalCost)}</td>
                        <td className="px-3 py-2.5 font-semibold">{usd(sp.totalRevenue)}</td>
                        <td className="px-3 py-2.5 font-semibold">{usd(sp.totalProfit)}</td>
                        <td className={`px-3 py-2.5 font-semibold ${sp.totalMargin >= i.targetMarginPct ? "text-good" : "text-warn"}`}>
                          {pct(sp.totalMargin)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  {sp.missingBasis > 0 && (
                    <p className="border-t border-line px-3 py-2 text-[11px] text-warn">
                      ▲ {sp.missingBasis} line{sp.missingBasis > 1 ? "s" : ""} booking revenue with no cost basis — combined margin is overstated until productivity is entered.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </Section>

        {/* 4 — COST BREAKDOWN */}
        <Section index={5} title="Cost Breakdown">
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
            <StatCard label="Weight" value={`${num(i.weightLb)} lb`} sub={`${num(e.weightTons, 2)} tons`} />
            <StatCard label="Field man-hours" value={num(e.fieldMH, 1)} sub="weight ÷ productivity" />
            <StatCard label="Total man-hours" value={num(e.totalMH, 1)} sub="incl. mobilization" />
            <StatCard label="Crew days" value={num(e.crewDays, 1)} sub={`${num(i.crewSize)} × ${num(i.hoursPerDay)} hrs`} />
            <StatCard label="Loaded labor rate" value={usd(e.loadedRate, 2)} sub="wage + burden" />
            <StatCard label="Burdened labor cost" value={usd(e.directLabor)} />
            <StatCard label="Tools / consumables" value={usd(e.tools)} />
            <StatCard label="Contingency" value={usd(e.contingency)} />
            <StatCard label="Fully-loaded cost" value={usd(e.totalCost)} tone="dark" />
            <StatCard label="Breakeven / ton" value={usd(e.breakevenPerTon)} />
          </div>
        </Section>

        {/* 5 — RECOMMENDED BID RESULTS */}
        <Section index={6} title="Recommended Bid" subtitle={`Priced to your ${pct(i.targetMarginPct, 0)} target margin, then rounded to the nearest quarter-cent.`}>
          {/* Hero */}
          <div className="border-b border-line bg-steel p-5 sm:p-6">
            <div className="flex flex-col items-start justify-between gap-5 sm:flex-row sm:items-end">
              <div>
                <div className="eyebrow text-[10px] text-white/55">{bidOverridden ? "Final bid (override)" : "Recommended bid"}</div>
                <div className="tnum font-display text-5xl font-bold leading-none text-white sm:text-6xl">{usd(bidWithTravel)}</div>
                <div className="mt-1 text-[11px] italic text-white/40">also known as Contract Value</div>
                {travelFoldsIn && (
                  <div className="mt-1 text-[11px] font-semibold text-rebarLite">includes +{cents(effTravelCents)}/lb out-of-town in the rate ({usd(travel.total)} cost, ¼¢ rounded up)</div>
                )}
                <div className="mt-2 text-sm text-white/60">
                  {num(i.weightLb)} lb · {num(e.weightTons, 2)} tons · {num(e.totalMH, 1)} labor hrs
                </div>
              </div>
              <div className="dim-line w-full px-3 py-2 text-center sm:w-auto sm:min-w-[180px]">
                <div className="eyebrow text-[10px] text-rebarLite">Bid rate{travelFoldsIn ? " (incl. travel)" : ""}</div>
                <div className="tnum font-display text-4xl font-bold leading-none text-white">{cents(bidWithTravelCents)}</div>
                <div className="text-[11px] uppercase tracking-eyebrow text-white/45">per lb</div>
                {travelFoldsIn && (
                  <div className="mt-1 tnum text-[10px] text-white/45">{cents(activeCents)} + {cents(effTravelCents)} travel (¼¢ rounded)</div>
                )}
              </div>
            </div>
          </div>

          {/* Final bid override */}
          <div className="flex flex-col gap-2 border-b border-line px-4 py-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="w-full sm:max-w-[240px]">
              <Field
                label="Final bid override"
                value={bidOverride}
                onChange={(x) => setBidOverride(x === "" ? "" : x)}
                step="any"
                suffix="¢/lb"
                placeholder={cents(roundedCents)}
                hint={bidOverridden ? "Using your bid · clear to return to recommended" : "Auto-rounded — type a number to override"}
              />
            </div>
            <div className="pb-1 text-[11px] text-slate2/80">
              Computed <span className="tnum font-semibold text-gunmetal">{cents(recommendedCents)}/lb</span>
              <span className="text-slate2/50"> · </span>
              rounded to <span className="tnum font-semibold text-gunmetal">{cents(roundedCents)}/lb</span>
              {bidOverridden && (
                <>
                  <span className="text-slate2/50"> · </span>
                  using <span className="tnum font-semibold text-rebar">{cents(activeCents)}/lb</span>
                </>
              )}
            </div>
          </div>
          {travelInBid && bidOverridden && !belowTravel && (
            <div className="border-b border-line bg-submitLite/40 px-4 py-2 text-[11px] text-submit">
              Your typed rate is the <span className="font-semibold">all-in</span> price — travel is inside it: {cents(activeCents)} work + {cents(effTravelCents)} travel = {cents(bidWithTravelCents)}/lb.
            </div>
          )}
          {belowTravel && (
            <div className="border-b border-line bg-bad/[0.08] px-4 py-2 text-[11px] text-bad">
              <span className="font-semibold">▲ Typed rate {cents(Number(bidOverride))}/lb is below the {cents(rawTravelCents)}/lb travel add-on.</span> It doesn’t cover travel — placement is clamped to 0, so profit and margin read as a loss. Raise the rate.
            </div>
          )}

          {/* Supporting metrics */}
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
            <StatCard label="Bid rate / lb" value={usd(d.perLb, 4)} />
            <StatCard label="Bid rate / ton" value={usd(d.perTon)} />
            <StatCard label="Operating profit" value={usd(d.grossProfit)} sub="after costs & overhead, pre-tax" tone={d.grossProfit >= 0 ? "good" : "bad"} />
            <StatCard label="Operating margin" value={pct(d.grossMargin)} tone={marginTone} />
            <StatCard label="Revenue / labor hr" value={usd(d.revenuePerMH, 2)} sub="rate × productivity" />
            <StatCard label="Profit / labor hr" value={usd(d.profitPerMH, 2)} sub="less loaded rate" />
          </div>
        </Section>

        {/* 6 — REVERSE BID ANALYSIS */}
        <Section index={7} title="Reverse Bid Analysis" subtitle="Enter a market bid rate to see the margin it implies — and the productivity your crew would need to hit at that price.">
          {travelFoldsIn && (
            <div className="mx-4 mt-4 rounded-md border border-warn/30 bg-warn/[0.08] px-3 py-2.5 text-[12px] leading-snug text-gunmetal">
              <span className="font-semibold text-warn">▲ Placement economics only.</span> Out-of-town (+{cents(effTravelCents)}/lb) is excluded here. Enter your <span className="font-semibold">placement rate {cents(activeCents)}/lb</span> — not the travel-inclusive {cents(bidWithTravelCents)}/lb — or the margin will read high. Travel is handled in the Recommended Bid section.
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-[220px_1fr] lg:items-start">
            <div className="rounded-md border border-line bg-white p-3.5">
              <Field label="Market / target bid rate" value={v.marketCentsPerLb} onChange={set("marketCentsPerLb")} step="any" suffix="¢/lb" hint={`${usd(rev.inputPerLb, 4)}/lb · ${usd(rev.inputPerTon)}/ton`} />
              <div className={`mt-3 rounded px-3 py-2 text-center text-sm font-semibold ${rev.atOrAboveTarget ? "bg-good/10 text-good" : "bg-bad/10 text-bad"}`}>
                {rev.atOrAboveTarget ? "At or above target" : "Below target — review price or productivity"}
              </div>
            </div>
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <StatCard label="Implied revenue" value={usd(rev.impliedBid)} />
                <StatCard label="Estimated cost" value={usd(e.totalCost)} />
                <StatCard label="Operating profit" value={usd(rev.impliedProfit)} tone={rev.impliedProfit >= 0 ? "good" : "bad"} />
                <StatCard label="Operating margin" value={pct(rev.impliedMargin)} tone={rev.atOrAboveTarget ? "good" : "bad"} />
                <StatCard label="Revenue / labor hr" value={usd(rev.revenuePerMH, 2)} />
                <StatCard label="Profit / labor hr" value={usd(rev.profitPerMH, 2)} />
              </div>

              {/* Productivity required at this bid price */}
              <div className="rounded-md border border-line bg-white p-3.5">
                <div className="mb-2.5 flex items-baseline justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-eyebrow text-slate2">Productivity needed at this price</span>
                  <span className="tnum text-[11px] text-slate2/80">
                    You planned <span className="font-semibold text-gunmetal">{num(i.outputLbPerMH)} lb/MH</span>
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <ProdCard
                    label={`For ${pct(i.targetMarginPct, 0)} target margin`}
                    prod={rev.targetMarginProd}
                    planned={i.outputLbPerMH}
                  />
                  <ProdCard label="To break even" prod={rev.breakEvenProd} planned={i.outputLbPerMH} breakeven />
                </div>
                <p className="mt-2.5 text-[11px] leading-snug text-slate2/70">
                  Lower than your planned pace means you have room to spare; higher means your crew must beat plan to make it work.
                </p>
              </div>
            </div>
          </div>
        </Section>

        {/* 7 — SENSITIVITY ANALYSIS */}
        <Section index={8} title="Sensitivity Analysis" subtitle="Centered on your Section 2 productivity, ±5 rows. Holds your bid fixed and shows how margin moves as production runs faster or slower. Your planned row is highlighted.">
          {travelFoldsIn && (
            <div className="mx-4 mt-4 rounded-md border border-warn/30 bg-warn/[0.08] px-3 py-2.5 text-[12px] leading-snug text-gunmetal">
              <span className="font-semibold text-warn">▲ Placement economics only.</span> Out-of-town (+{cents(effTravelCents)}/lb) is excluded here. Hold your <span className="font-semibold">placement rate {cents(activeCents)}/lb</span> — not the travel-inclusive {cents(bidWithTravelCents)}/lb — or the margins will read high.
            </div>
          )}
          <div className="flex flex-col gap-2 px-4 pt-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="w-full sm:max-w-[260px]">
              <Field
                label="Bid price to hold"
                value={sensBidOverride}
                onChange={(x) => setSensBidOverride(x === "" ? "" : x)}
                step="any"
                suffix="¢/lb"
                placeholder={cents(e.bidCentsPerLb)}
                hint={sensBidOverride === "" ? "Tracking recommended bid — type to test another price" : "Testing your price · clear the field to return to recommended"}
              />
            </div>
            <div className="pb-1 text-[11px] text-slate2/80">
              Holding <span className="tnum font-semibold text-gunmetal">{cents(lockedCents)}/lb</span>
              {sensBidOverride === "" ? " (recommended)" : " (manual)"}
            </div>
          </div>

          <div className="overflow-x-auto p-1 sm:p-2">
            <table className="tnum w-full min-w-[520px] border-collapse text-right text-sm">
              <thead>
                <tr className="text-[10px] uppercase tracking-eyebrow text-slate2">
                  <th className="px-3 py-2 text-left font-semibold">lb/MH</th>
                  <th className="px-3 py-2 font-semibold">Field MH</th>
                  <th className="px-3 py-2 font-semibold">Total MH</th>
                  <th className="px-3 py-2 font-semibold">Fully-loaded cost</th>
                  <th className="px-3 py-2 font-semibold">Operating profit</th>
                  <th className="px-3 py-2 font-semibold">Margin</th>
                </tr>
              </thead>
              <tbody>
                {sens.map((r) => {
                  const planned = Number(r.out) === Number(i.outputLbPerMH);
                  const atOrAbove = r.margin >= i.targetMarginPct - 1e-9; // epsilon avoids float noise at equality
                  return (
                    <tr key={r.out} className={`border-t border-line ${planned ? "bg-rebar/[0.08]" : ""}`}>
                      <td className={`px-3 py-2.5 text-left font-display font-semibold ${planned ? "text-rebar" : "text-gunmetal"}`}>
                        {num(r.out)}
                        {planned && <span className="ml-1.5 align-middle text-[9px] uppercase tracking-eyebrow text-rebar">Planned</span>}
                      </td>
                      <td className="px-3 py-2.5 text-slate2">{num(r.fieldMH, 1)}</td>
                      <td className="px-3 py-2.5 text-slate2">{num(r.totalMH, 1)}</td>
                      <td className="px-3 py-2.5">{usd(r.cost)}</td>
                      <td className={`px-3 py-2.5 ${r.profit >= 0 ? "text-good" : "text-bad"}`}>{usd(r.profit)}</td>
                      <td className="px-3 py-2.5">
                        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${atOrAbove ? "bg-good/[0.12] text-good" : "bg-warn/[0.12] text-warn"}`}>
                          {pct(r.margin)}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-2.5 text-[11px] text-slate2/70">
            Bid price is held fixed across every row, so margin and operating profit show what you'd actually earn at each productivity level. Green meets or beats your {pct(i.targetMarginPct, 0)} target; amber falls below. Cost uses the same compounding method as the headline estimate.
          </p>
        </Section>

        {/* 8 — BID SUMMARY */}
        <Section index={9} title="Bid Summary">
          <div className="p-4">
            <div className="rounded-md border border-line bg-white">
              <SummaryRow k="Project" val={v.projectName || "—"} />
              {(Array.isArray(v.client) ? v.client.length > 0 : !!v.client) && <SummaryRow k="GC" val={Array.isArray(v.client) ? v.client.join(", ") : v.client} />}
              {v.fabricator && v.fabricator.length > 0 && <SummaryRow k="Fabricator" val={v.fabricator.join(", ")} />}
              {v.cityCounty && <SummaryRow k="City / County" val={v.cityCounty} />}
              {v.bidDueDate && <SummaryRow k="Bid due" val={v.bidDueDate} />}
              {v.submissionDate && <SummaryRow k="Submitted" val={v.submissionDate} />}
              <SummaryRow k="Type" val={v.projectType} />
              <SummaryRow k="Weight" val={`${num(i.weightLb)} lb · ${num(e.weightTons, 2)} tons`} />
              <SummaryRow k="Productivity" val={`${num(i.outputLbPerMH)} lb/MH`} />
              <SummaryRow k="Labor hours" val={`${num(e.totalMH, 1)} MH · ${num(e.crewDays, 1)} crew days`} />
              <SummaryRow k="Fully-loaded cost" val={usd(e.totalCost)} />
              {travelFoldsIn ? (
                <>
                  <SummaryRow k="Placement (work)" val={`${usd(d.bid)} · ${cents(activeCents)}/lb · ${usd(d.perTon)}/ton`} />
                  <SummaryRow k="Out-of-town" val={`${usd(travel.total)} · +${cents(travel.centsPerLb)}/lb cost`} />
                  <SummaryRow k="Bid to GC (all-in)" val={`${usd(bidWithTravel)} · ${cents(bidWithTravelCents)}/lb`} strong />
                </>
              ) : (
                <>
                  <SummaryRow k={bidOverridden ? "Final bid" : "Recommended bid"} val={`${usd(d.bid)} · ${cents(activeCents)}/lb · ${usd(d.perTon)}/ton`} strong />
                  {v.travelOn && <SummaryRow k="Out-of-town" val={`${usd(travel.total)} · +${cents(travel.centsPerLb)}/lb (billed separately)`} />}
                </>
              )}
              <SummaryRow k={travelFoldsIn ? "Operating profit (placement)" : "Operating profit"} val={usd(d.grossProfit)} />
              <SummaryRow k={travelFoldsIn ? "Operating margin (placement)" : "Operating margin"} val={pct(d.grossMargin)} last />
            </div>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
              <button
                onClick={saveToNotion}
                disabled={notionStatus === "saving" || !v.quoteSource}
                title={!v.quoteSource ? "Pick a quote source first" : undefined}
                className="w-full rounded-md bg-gunmetal py-3 font-display font-semibold uppercase tracking-wide text-white transition hover:bg-steel active:translate-y-px disabled:opacity-60 sm:w-auto sm:px-8"
              >
                {notionStatus === "saving"
                  ? "Saving…"
                  : notionStatus === "saved"
                  ? "Saved to OS ✓"
                  : "Save to OS"}
              </button>
              <button
                onClick={copySummary}
                className="w-full rounded-md bg-rebar py-3 font-display font-semibold uppercase tracking-wide text-white transition hover:bg-rebarLite active:translate-y-px sm:w-auto sm:px-8"
              >
                {copied ? "Copied ✓" : "Copy to clipboard"}
              </button>
            </div>
            {!v.quoteSource && <p className="mt-2 text-[12px] text-slate2">Pick a quote source (top of the form) to save.</p>}
            {notionStatus === "saved" && (
              <div className="mt-3 rounded-md border border-good/30 bg-good/[0.08] px-4 py-3 text-sm text-good">
                <span className="font-semibold">Saved to OS ✓</span>{" "}
                <span className="text-good/90">
                  {v.projectName ? `“${v.projectName}” ` : ""}booked at {cents(bidWithTravelCents)}/lb · {usd((hasSpecialty ? sp.totalRevenue : d.bid) + (travelFoldsIn ? travel.total : 0))}
                  {hasSpecialty ? " (rebar + specialty)" : ""}. A new row was created in the Bid Tracker.
                </span>
                {saveInfo && hasSpecialty && saveInfo.errors.length === 0 && (
                  <span className="text-good/90"> · {saveInfo.written} specialty line{saveInfo.written === 1 ? "" : "s"} written to Line Items.</span>
                )}
                {saveInfo && saveInfo.errors.length > 0 && (
                  <div className="mt-2 rounded-md border border-warn/40 bg-warn/[0.10] px-3 py-2 text-[12px] text-warn">
                    <span className="font-semibold">⚠ {saveInfo.errors.length} specialty line{saveInfo.errors.length === 1 ? "" : "s"} did not reach the Line Items DB</span>
                    {saveInfo.written > 0 && <span className="text-warn/90"> ({saveInfo.written} did save)</span>}
                    <span className="text-warn/90">: </span>
                    <span className="break-words text-warn/90">{saveInfo.errors.join(" · ")}</span>
                  </div>
                )}
                {debugOn && notionMsg && <p className="mt-2 break-all text-[10px] text-slate2/70">{notionMsg}</p>}
              </div>
            )}
            {notionStatus === "error" && (
              <p className="mt-2 text-sm text-bad">{notionMsg}</p>
            )}
          </div>
        </Section>

        <footer className="mt-8 text-center text-[11px] text-slate2/60">
          Ammex Rebar Placers · Estimating assumptions are user-controlled · Calculator performs the math only
        </footer>
      </main>
    </div>
  );
}

function ProdCard({ label, prod, planned, breakeven }) {
  const p = Number(planned) || 0;
  let value, tone, note;
  if (prod == null || !isFinite(prod) || prod <= 0) {
    value = "—";
    tone = "bad";
    note = breakeven ? "Loses money at any pace" : "Not achievable at any pace";
  } else {
    value = `${num(prod, 0)} lb/MH`;
    const withinPlan = prod <= p + 1e-9;
    if (breakeven) {
      tone = withinPlan ? "default" : "bad";
      note = withinPlan ? "Below your planned pace" : "Above plan — underwater at your pace";
    } else {
      tone = withinPlan ? "good" : "warn";
      note = withinPlan ? "At or below your planned pace" : "Must beat your planned pace";
    }
  }
  const tones = {
    default: "border-line bg-white text-gunmetal",
    good: "border-good/30 bg-white text-good",
    warn: "border-warn/40 bg-white text-warn",
    bad: "border-bad/30 bg-white text-bad",
  };
  return (
    <div className={`rounded-md border p-3 ${tones[tone]}`}>
      <div className="text-[10px] font-semibold uppercase tracking-eyebrow text-slate2/70">{label}</div>
      <div className="tnum mt-1.5 font-display text-2xl font-semibold leading-none">{value}</div>
      <div className="mt-1 text-[11px] leading-snug text-slate2/70">{note}</div>
    </div>
  );
}

function SearchSelect({ label, value, onChange, options, multi = false, placeholder = "Select", addLabel = "+ Add new" }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const boxRef = useRef(null);

  const loading = options === null;
  const list = Array.isArray(options) ? options : [];
  const selected = multi ? (Array.isArray(value) ? value : value ? [value] : []) : value ? [value] : [];
  // ensure current selections always show even if not (yet) in Notion's list
  const full = [...new Set([...selected, ...list])];
  const filtered = full.filter((o) => o.toLowerCase().includes(q.trim().toLowerCase()));

  useEffect(() => {
    const onDoc = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) { setOpen(false); setAdding(false); setQ(""); } };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const close = () => { setOpen(false); setAdding(false); setQ(""); setWarn(null); };
  const pick = (o) => {
    if (multi) {
      const has = selected.includes(o);
      if (has) {
        onChange(selected.filter((x) => x !== o)); // deselect: keep open
      } else {
        onChange([...selected, o]); close(); // add: close (reopen to add another)
      }
    } else {
      onChange(o); close();
    }
  };
  // Before a new name is created, check it against the list (lib/nameMatch.js —
  // the same check the OS and Rex use): same name in another case → use the
  // existing one; a look-alike → ask first.
  const [warn, setWarn] = useState(null);   // { name, like[] }
  const choose = (name) => {
    onChange(multi ? (selected.includes(name) ? selected : [...selected, name]) : name);
    setDraft(""); setWarn(null); close();
  };
  const commitNew = () => {
    const c = checkNewName(draft, list);
    if (!c.name) return;
    if (c.exact) return choose(c.exact);
    if (c.like.length) return setWarn({ name: c.name, like: c.like });
    choose(c.name);
  };

  const summary = selected.length === 0 ? "" : multi ? selected.join(", ") : selected[0];

  return (
    <div className="block" ref={boxRef}>
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate2">{label}</span>
      <div className="relative">
        <button
          type="button"
          onClick={() => !loading && setOpen((o) => !o)}
          className="flex w-full items-center justify-between rounded-md border border-line bg-white px-3 py-2.5 text-left text-[15px] text-gunmetal outline-none focus:border-rebar focus:ring-2 focus:ring-rebar/20"
        >
          <span className={summary ? "" : "text-slate2/50"}>{loading ? "Loading…" : summary || placeholder}</span>
          <span className="text-slate2">▾</span>
        </button>

        {open && !loading && (
          <div className="absolute z-20 mt-1 w-full rounded-md border border-line bg-white shadow-lg">
            <div className="border-b border-line p-2">
              <input
                autoFocus
                className="w-full rounded border border-line px-2.5 py-1.5 text-sm outline-none focus:border-rebar"
                placeholder="Search…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <div className="max-h-56 overflow-y-auto py-1">
              {filtered.length === 0 && !adding && (
                <div className="px-3 py-2 text-sm text-slate2/60">No matches</div>
              )}
              {filtered.map((o) => {
                const on = selected.includes(o);
                return (
                  <button
                    key={o}
                    type="button"
                    onClick={() => pick(o)}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-paper ${on ? "text-rebar font-semibold" : "text-gunmetal"}`}
                  >
                    <span>{o}</span>
                    {on && <span>✓</span>}
                  </button>
                );
              })}
            </div>
            <div className="border-t border-line p-2">
              {adding ? (
                <>
                <div className="flex gap-2">
                  <input
                    autoFocus
                    className="w-full rounded border border-line px-2.5 py-1.5 text-sm outline-none focus:border-rebar"
                    placeholder="New name"
                    value={draft}
                    onChange={(e) => { setDraft(e.target.value); setWarn(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") commitNew(); if (e.key === "Escape") { setAdding(false); setDraft(""); setWarn(null); } }}
                  />
                  <button type="button" onClick={commitNew} className="rounded bg-rebar px-3 text-[11px] font-semibold uppercase tracking-wide text-white">Add</button>
                </div>
                {warn && (
                  <div role="alert" className="mt-2 rounded border border-amber-300 bg-amber-50 p-2 text-[12px] text-gunmetal">
                    <p className="mb-1.5">&ldquo;{warn.name}&rdquo; looks like {warn.like.length > 1 ? "these" : "one"} you already have:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {warn.like.map((n) => (
                        <button key={n} type="button" onClick={() => choose(n)} className="rounded border border-line bg-white px-2 py-1 font-semibold text-rebar hover:border-rebar">Use {n}</button>
                      ))}
                      <button type="button" onClick={() => choose(warn.name)} className="rounded border border-amber-400 px-2 py-1 text-amber-800 hover:bg-amber-100">Add &ldquo;{warn.name}&rdquo; anyway</button>
                    </div>
                  </div>
                )}
                </>
              ) : (
                <button type="button" onClick={() => setAdding(true)} className="w-full rounded px-2 py-1.5 text-left text-[13px] font-semibold text-rebar hover:bg-paper">
                  {addLabel}
                </button>
              )}
            </div>

          </div>
        )}
      </div>
      <span className="mt-1 block text-[11px] text-slate2/70">
        {loading ? "Pulling options from Notion…" : "Pulled live from Notion · search or add new"}
      </span>
    </div>
  );
}
function FabricatorPicker({ value, onChange }) {
  const sel = Array.isArray(value) ? value : [];
  const toggle = (name) => {
    if (sel.includes(name)) onChange(sel.filter((x) => x !== name));
    else if (sel.length < 2) onChange([...sel, name]);
  };
  return (
    <div>
      <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate2">Fabricator</span>
      <div className="flex flex-wrap gap-2">
        {FABRICATORS.map((name) => {
          const on = sel.includes(name);
          const atMax = !on && sel.length >= 2;
          return (
            <button
              key={name}
              type="button"
              onClick={() => toggle(name)}
              disabled={atMax}
              className={`rounded-md border px-3 py-2 text-sm font-medium transition active:translate-y-px ${
                on
                  ? "border-rebar bg-rebar text-white"
                  : atMax
                  ? "border-line bg-white text-slate2/40"
                  : "border-line bg-white text-gunmetal hover:border-rebar hover:text-rebar"
              }`}
            >
              {name}
            </button>
          );
        })}
      </div>
      <span className="mt-1 block text-[11px] text-slate2/70">Pick up to two</span>
    </div>
  );
}

function SummaryRow({ k, val, strong, last }) {
  return (
    <div className={`flex items-center justify-between gap-4 px-4 py-2.5 ${last ? "" : "border-b border-line"}`}>
      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate2">{k}</span>
      <span className={`tnum text-right ${strong ? "font-display text-lg font-bold text-rebar" : "text-gunmetal"}`}>{val}</span>
    </div>
  );
}

// Percent fields: store as decimals (workbook style), edit as whole numbers.
const pctIn = (d) => (d === "" || d == null ? "" : Math.round(d * 1000) / 10);
const pctOut = (x) => (x === "" || x == null ? "" : Number(x) / 100);
