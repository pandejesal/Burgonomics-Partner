/**
 * RETIRED (W10-R3-F12) — this module is intentionally NOT routed.
 *
 * It is reachable only from the retired campaigns board; the
 * /admin/campaigns/create route redirects to /admin/orders. Kept only because
 * the repository's audience-honesty guards still read this file.
 */
import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { isSafeDeepLink, isSafeImageUrl } from "@/utils/urlSafety";
import {
  ArrowLeft,
  Check,
  Megaphone,
  Users,
  MessageSquare,
  Sparkles,
  Calendar,
  Phone,
  Mail,
  Bell,
} from "lucide-react";
import { PageHeader } from "../components/Headers";
import { AdminCard } from "../components/Cards";
import { AdminButton } from "../components/Buttons";
import { CustomerAvatar } from "../components/CustomerAvatar";
import { customerStorage, SavedSegment, CustomerProfile } from "./customersData";
import { marketingStorage, MarketingCampaign } from "./marketingData";
import { useAdmin } from "../hooks/useAdmin";
import { useStores } from "../dashboard/hooks/useDashboardData";
import { actorLabelFor } from "./AdminCustomersPage";

export const AdminCreateCampaignPage: React.FC = () => {
  const navigate = useNavigate();
  const { role, admin } = useAdmin();
  // W6-R3-F2: the draft records the ACTING operator, mirroring the customer
  // board. The store used to stamp a hardcoded person's name on every draft.
  const actorLabel = actorLabelFor(admin?.fullName, role);
  const [step, setStep] = useState(1);
  const [segments, setSegments] = useState<SavedSegment[]>([]);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);

  // Wizard state fields
  const [campaignName, setCampaignName] = useState("");
  const [campaignDesc, setCampaignDesc] = useState("");
  const [objective, setObjective] = useState<MarketingCampaign["objective"]>("Sales Conversion");
  const [channels, setChannels] = useState<MarketingCampaign["channels"]>(["Push"]);

  const [audienceType, setAudienceType] = useState<MarketingCampaign["audienceType"]>("Entire Base");
  const [selectedSegmentId, setSelectedSegmentId] = useState("");
  // W8-R3-F11: no city/outlet is pre-selected. The old hardcoded defaults
  // (Ahmedabad / Burgonomics Navrangpura) put a real-looking outlet in the
  // filter even though no store directory had been read. Options now come from
  // the live `admin_stores` directory and an empty choice blocks activation.
  const [selectedCity, setSelectedCity] = useState("");
  const [selectedStore, setSelectedStore] = useState("");
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([]);

  const { data: storeDirectory = [] } = useStores();
  const cityOptions = [...new Set(
    storeDirectory.map((store) => store.city?.trim()).filter((city): city is string => !!city),
  )].sort((a, b) => a.localeCompare(b));
  const storeOptions = [...new Set(
    storeDirectory.map((store) => store.name?.trim()).filter((name): name is string => !!name),
  )].sort((a, b) => a.localeCompare(b));

  const [msgTitle, setMsgTitle] = useState("");
  const [msgBody, setMsgBody] = useState("");
  const [msgImage, setMsgImage] = useState("");
  const [deepLink, setDeepLink] = useState("burgonomics://menu");
  const [couponCode, setCouponCode] = useState("");

  const [scheduleType, setScheduleType] = useState<"now" | "later">("now");
  const [scheduledDateTime, setScheduledDateTime] = useState("");
  const [abTestingEnabled, setAbTestingEnabled] = useState(false);
  const [abSubjectA, setAbSubjectA] = useState("");
  const [abSubjectB, setAbSubjectB] = useState("");
  const [abSplitPercent, setAbSplitPercent] = useState(20);

  useEffect(() => {
    setSegments(customerStorage.getSegments());
    setCustomers(customerStorage.getCustomers());
  }, []);

  const toggleChannel = (chan: MarketingCampaign["channels"][number]) => {
    setChannels((prev) => (prev.includes(chan) ? prev.filter((c) => c !== chan) : [...prev, chan]));
  };

  const toggleCustomerSelection = (id: string) => {
    setSelectedCustomerIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id],
    );
  };

  const validateStep = () => {
    if (step === 1) {
      return campaignName.trim().length > 0 && channels.length > 0;
    }
    if (step === 2) {
      if (audienceType === "Custom Segment") return selectedSegmentId.length > 0;
      if (audienceType === "Manual Selection") return selectedCustomerIds.length > 0;
      // A segmented audience with an empty filter would reach nobody, so the
      // wizard cannot advance until a real city/outlet is chosen.
      if (audienceType === "City Specific") return selectedCity.trim().length > 0;
      if (audienceType === "Store Specific") return selectedStore.trim().length > 0;
      return true;
    }
    if (step === 3) {
      return msgTitle.trim().length > 0 && msgBody.trim().length > 0;
    }
    if (step === 4) {
      if (scheduleType === "later") return scheduledDateTime.length > 0;
      if (abTestingEnabled) return abSubjectA.trim().length > 0 && abSubjectB.trim().length > 0;
      return true;
    }
    return true;
  };

  const handleNext = () => {
    if (validateStep()) {
      setStep((prev) => prev + 1);
    }
  };

  const handlePrev = () => {
    setStep((prev) => prev - 1);
  };

  const [linkError, setLinkError] = useState("");

  const handleSaveDraft = () => {
    // Deep links + images persist into push payloads: reject non-allowlisted
    // schemes/hosts here, not at tap time on a customer's phone.
    if (deepLink.trim() && !isSafeDeepLink(deepLink)) {
      setLinkError("Deep link must be burgonomics://menu|offers|stores|orders|profile or an https://burgonomics.com (or partner/netlify) URL.");
      return;
    }
    if (msgImage.trim() && !isSafeImageUrl(msgImage)) {
      setLinkError("Image must be an https:// URL (no data:, javascript:, or file:).");
      return;
    }
    setLinkError("");
    let audienceVal = "";
    if (audienceType === "Custom Segment") {
      const seg = segments.find((s) => s.id === selectedSegmentId);
      audienceVal = seg ? seg.name : "";
    } else if (audienceType === "City Specific") {
      audienceVal = selectedCity;
    } else if (audienceType === "Store Specific") {
      audienceVal = selectedStore;
    } else if (audienceType === "Manual Selection") {
      audienceVal = `${selectedCustomerIds.length} profiles`;
    }

    const payload: Omit<MarketingCampaign, "id" | "createdAt" | "stats"> = {
      name: campaignName,
      description: campaignDesc || `Campaign pushing ${msgTitle}`,
      objective,
      channels,
      // A new campaign is always a device-local DRAFT. The previous code wrote
      // "Active"/"Scheduled", which claimed a live send or a queued job that no
      // provider or scheduler in this stack can perform.
      status: "Draft",
      // Acting operator, never a hardcoded identity; blank becomes "Unknown operator".
      createdBy: actorLabel,
      audienceType,
      audienceFilterValue: audienceVal,
      messageTitle: msgTitle,
      messageBody: msgBody,
      messageImage: msgImage || undefined,
      deepLink: deepLink || undefined,
      couponCode: couponCode || undefined,
      scheduledTime: scheduleType === "later" ? scheduledDateTime : undefined,
      abTesting: abTestingEnabled
        ? {
            enabled: true,
            subjectA: abSubjectA,
            subjectB: abSubjectB,
            splitPercent: abSplitPercent,
            metricsA: { sent: 0, opened: 0, revenue: 0 },
            metricsB: { sent: 0, opened: 0, revenue: 0 },
          }
        : undefined,
    };

    marketingStorage.createCampaign(payload);
    void navigate("/admin/campaigns" );
  };

  const stepTitles = [
    "Core Details & Objectives",
    "Target Audience Segment",
    "Composed Message Builder",
    "Draft Timing",
    "Final Review & Save",
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button
          type="button" aria-label="Back to campaigns"
          onClick={() => void navigate("/admin/campaigns" )}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-gray-100 dark:border-gray-800 bg-white dark:bg-[#1A1A1A] hover:bg-gray-50 dark:hover:bg-gray-900 text-gray-500 transition-all cursor-pointer"
        >
          <ArrowLeft size={16} />
        </button>
        <PageHeader
          title="Create Campaign Draft"
          description="Draft a campaign for this device's local list. No send provider, queue or scheduler is wired, so nothing leaves this browser."
          breadcrumbs={[
            { label: "Marketing Hub", to: "/admin/marketing" },
            { label: "Campaigns", to: "/admin/campaigns" },
            { label: "Create Wizard" },
          ]}
        />
      </div>

      {/* Progress timeline tracker */}
      <div className="grid grid-cols-5 gap-4">
        {[1, 2, 3, 4, 5].map((s) => (
          <div key={s} className="space-y-2">
            <div
              className={`h-2 rounded-full transition-all duration-300 ${
                s <= step
                  ? "bg-primary dark:bg-emerald-500 shadow-[0_2px_8px_rgba(14,72,37,0.15)]"
                  : "bg-gray-200 dark:bg-gray-800"
              }`}
            />
            <span
              className={`hidden md:block text-[10px] font-black uppercase tracking-wider ${
                s === step ? "text-primary dark:text-emerald-400 font-extrabold" : "text-gray-400"
              }`}
            >
              Step {s}: {stepTitles[s - 1].split(" ")[0]}
            </span>
          </div>
        ))}
      </div>

      {/* Wizard Content Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <AdminCard title={`Step ${step} of 5: ${stepTitles[step - 1]}`}>
            {/* STEP 1: OBJECTIVES & DETAILS */}
            {step === 1 && (
              <div className="space-y-5">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Campaign Name
                  </label>
                  <input
                    type="text"
                    value={campaignName}
                    onChange={(e) => setCampaignName(e.target.value)}
                    placeholder="e.g. Ahmedabad Sunday Fries Blast"
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:border-primary focus:outline-none dark:text-white"
                  />
                  <p className="text-[10px] text-gray-400">
                    A unique, scannable title used internally to search your marketing ledger.
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Description / Internal Notes
                  </label>
                  <textarea
                    value={campaignDesc}
                    onChange={(e) => setCampaignDesc(e.target.value)}
                    placeholder="Brief outline explaining the offer goals, targeted locations, or promo structures..."
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:border-primary focus:outline-none h-24 dark:text-white resize-none"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Campaign Strategic Objective
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {([
                      "Sales Conversion",
                      "User Retention",
                      "Brand Awareness",
                      "Re-engagement",
                      "Feedback Survey",
                    ] as const).map((obj) => (
                      <button
                        key={obj}
                        type="button"
                        onClick={() => setObjective(obj)}
                        className={`flex items-center gap-3 p-3.5 rounded-2xl border text-left text-xs font-bold transition-all ${
                          objective === obj
                            ? "border-primary bg-primary/5 text-primary dark:border-emerald-500 dark:text-emerald-400 dark:bg-emerald-950/20 shadow-sm"
                            : "border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900 text-gray-600 dark:text-gray-300"
                        }`}
                      >
                        <Megaphone size={14} className="shrink-0 text-accent dark:text-accent-light" />
                        <span>{obj}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Channels Recorded on the Draft (Multi-Select)
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {([
                      { id: "Push", label: "App Push", icon: Bell },
                      { id: "WhatsApp", label: "WhatsApp", icon: Phone },
                      { id: "SMS", label: "SMS Gateway", icon: MessageSquare },
                      { id: "Email", label: "Email Blast", icon: Mail },
                    ] as const).map((item) => {
                      const isSelected = channels.includes(item.id);
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => toggleChannel(item.id)}
                          className={`flex flex-col items-center justify-center p-4 rounded-2xl border text-center gap-2 transition-all ${
                            isSelected
                              ? "border-primary bg-primary/5 text-primary dark:border-emerald-500 dark:text-emerald-400 dark:bg-emerald-950/20 shadow-sm"
                              : "border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900 text-gray-500 dark:text-gray-400"
                          }`}
                        >
                          <Icon size={18} />
                          <span className="text-[10px] font-black uppercase tracking-wider">
                            {item.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* STEP 2: TARGET AUDIENCE */}
            {step === 2 && (
              <div className="space-y-5">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Target Recipient Filter
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {([
                      {
                        id: "Entire Base",
                        label: "Entire Customer Base",
                        desc: "Records all profiles on this device as the audience",
                      },
                      {
                        id: "Custom Segment",
                        label: "Custom Segment Vault",
                        desc: "Use saved smart-query filters",
                      },
                      {
                        id: "City Specific",
                        label: "City Specific Cohort",
                        desc: "Filter users living in certain cities",
                      },
                      {
                        id: "Store Specific",
                        label: "Preferred Store Cohort",
                        desc: "Filter by customer preferred store",
                      },
                      {
                        id: "Manual Selection",
                        label: "Manual Direct List",
                        desc: "Select specific individual customers",
                      },
                    ] as const).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setAudienceType(item.id)}
                        className={`p-4 rounded-2xl border text-left transition-all space-y-1 ${
                          audienceType === item.id
                            ? "border-primary bg-primary/5 text-primary dark:border-emerald-500 dark:text-emerald-400 dark:bg-emerald-950/20 shadow-sm"
                            : "border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900 text-gray-600 dark:text-gray-300"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Users size={14} className="text-accent dark:text-accent-light" />
                          <span className="text-xs font-bold uppercase tracking-wider">
                            {item.label}
                          </span>
                        </div>
                        <p className="text-[10px] text-gray-400 font-medium">{item.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Sub configuration options depending on audience choice */}
                {audienceType === "Custom Segment" && (
                  <div className="space-y-2 p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Choose Segment Vault query
                    </label>
                    <select
                      value={selectedSegmentId}
                      onChange={(e) => setSelectedSegmentId(e.target.value)}
                      className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-4 py-3 text-sm focus:outline-none dark:text-white"
                    >
                      <option value="">-- Choose Segment --</option>
                      {segments.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.description})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {audienceType === "City Specific" && (
                  <div className="space-y-2 p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Select target city
                    </label>
                    <select
                      value={selectedCity}
                      onChange={(e) => setSelectedCity(e.target.value)}
                      className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-4 py-3 text-sm focus:outline-none dark:text-white"
                    >
                      <option value="">-- Choose a city from the store directory --</option>
                      {cityOptions.map((city) => (
                        <option key={city} value={city}>
                          {city}
                        </option>
                      ))}
                    </select>
                    {cityOptions.length === 0 && (
                      <p className="text-[10px] font-semibold text-gray-400">
                        No city is available yet — the store directory returned none, so
                        this filter cannot target anyone.
                      </p>
                    )}
                  </div>
                )}

                {audienceType === "Store Specific" && (
                  <div className="space-y-2 p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Select target store outlet
                    </label>
                    <select
                      value={selectedStore}
                      onChange={(e) => setSelectedStore(e.target.value)}
                      className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-4 py-3 text-sm focus:outline-none dark:text-white"
                    >
                      <option value="">-- Choose an outlet from the store directory --</option>
                      {storeOptions.map((store) => (
                        <option key={store} value={store}>
                          {store}
                        </option>
                      ))}
                    </select>
                    {storeOptions.length === 0 && (
                      <p className="text-[10px] font-semibold text-gray-400">
                        No outlet is available yet — the store directory returned none, so
                        this filter cannot target anyone.
                      </p>
                    )}
                  </div>
                )}

                {audienceType === "Manual Selection" && (
                  <div className="space-y-2 p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Check customers to target (Selected: {selectedCustomerIds.length})
                    </label>
                    <div className="max-h-[220px] overflow-y-auto space-y-2 pr-2">
                      {customers.map((cust) => (
                        <div
                          key={cust.id}
                          onClick={() => toggleCustomerSelection(cust.id)}
                          className="flex items-center justify-between p-2.5 rounded-xl border border-gray-200/50 dark:border-gray-850 bg-white dark:bg-black cursor-pointer hover:border-primary"
                        >
                          <div className="flex items-center gap-2.5">
                            <CustomerAvatar
                              fullName={cust.fullName}
                              avatarUrl={cust.avatar}
                              className="h-7 w-7 rounded-full"
                            />
                            <div>
                              <span className="block text-xs font-bold dark:text-white">
                                {cust.fullName}
                              </span>
                              <span className="block text-[10px] text-gray-400">
                                {cust.phone} • {cust.city}
                              </span>
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={selectedCustomerIds.includes(cust.id)}
                            onChange={() => {}} // handled by div click
                            className="h-4 w-4 rounded-md border-gray-300 accent-[#0E4825]"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* STEP 3: MESSAGE COMPOSER */}
            {step === 3 && (
              <div className="space-y-5">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Message Notification Title / Header
                  </label>
                  <input
                    type="text"
                    value={msgTitle}
                    onChange={(e) => setMsgTitle(e.target.value)}
                    placeholder="e.g. Free Peri-Peri Fries Today"
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:border-primary focus:outline-none dark:text-white"
                  />
                  <p className="text-[10px] text-gray-400">
                    Supports template variables like{" "}
                    <code className="bg-gray-100 dark:bg-gray-800 px-1 py-0.5 rounded font-mono">
                      {"{{customer_name}}"}
                    </code>
                    .
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Message Body Text
                  </label>
                  <textarea
                    value={msgBody}
                    onChange={(e) => setMsgBody(e.target.value)}
                    placeholder="Hi {{customer_name}}, hungry? Order your burger on our app and get Peri-Peri fries + shake FREE! Valid today at {{store_name}}."
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:border-primary focus:outline-none h-28 dark:text-white resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Promotion Image URL (Optional)
                    </label>
                    <input
                      type="text"
                      value={msgImage}
                      onChange={(e) => setMsgImage(e.target.value)}
                      placeholder="https://images.unsplash.com/..."
                      className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:outline-none dark:text-white"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Associated Coupon Code (Optional)
                    </label>
                    <input
                      type="text"
                      value={couponCode}
                      onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                      placeholder="e.g. DAMNGOOD50"
                      className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:outline-none dark:text-white"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    In-App Routing deep link (Optional)
                  </label>
                  <input
                    type="text"
                    value={deepLink}
                    onChange={(e) => setDeepLink(e.target.value)}
                    placeholder="burgonomics://menu/fries"
                    className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-transparent px-4 py-3 text-sm focus:outline-none dark:text-white"
                  />
                  {linkError && (
                    <p role="alert" className="text-[11px] font-bold text-rose-500">
                      {linkError}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* STEP 4: DRAFT TIMING */}
            {step === 4 && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                    Draft Timing
                  </label>
                  <div className="flex gap-4">
                    <button
                      type="button"
                      onClick={() => setScheduleType("now")}
                      className={`flex-1 flex flex-col items-center justify-center p-5 rounded-2xl border text-center gap-2 transition-all ${
                        scheduleType === "now"
                          ? "border-primary bg-primary/5 text-primary dark:border-emerald-500 dark:text-emerald-400 dark:bg-emerald-950/20 shadow-sm"
                          : "border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900 text-gray-500 dark:text-gray-400"
                      }`}
                    >
                      <Sparkles size={18} className="text-accent dark:text-accent-light" />
                      <span className="text-xs font-black uppercase tracking-wider">
                        Save Immediately
                      </span>
                      <p className="text-[10px] text-gray-400 font-medium">
                        Records the draft now — nothing is sent
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setScheduleType("later")}
                      className={`flex-1 flex flex-col items-center justify-center p-5 rounded-2xl border text-center gap-2 transition-all ${
                        scheduleType === "later"
                          ? "border-primary bg-primary/5 text-primary dark:border-emerald-500 dark:text-emerald-400 dark:bg-emerald-950/20 shadow-sm"
                          : "border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900 text-gray-500 dark:text-gray-400"
                      }`}
                    >
                      <Calendar size={18} className="text-primary" />
                      <span className="text-xs font-black uppercase tracking-wider">
                        Record a Target Date
                      </span>
                      <p className="text-[10px] text-gray-400 font-medium">
                        Stores a requested slot on this device — no scheduler fires
                      </p>
                    </button>
                  </div>
                </div>

                {scheduleType === "later" && (
                  <div className="space-y-2 p-4 rounded-2xl bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-800 animate-fadeIn">
                    <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                      Requested Target Date & Time (stored only)
                    </label>
                    <input
                      type="datetime-local"
                      value={scheduledDateTime}
                      onChange={(e) => setScheduledDateTime(e.target.value)}
                      className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-4 py-3 text-sm focus:outline-none dark:text-white"
                    />
                  </div>
                )}

                <div className="border-t border-gray-100 dark:border-gray-800 pt-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="block text-xs font-bold text-gray-700 dark:text-gray-300 uppercase tracking-wider">
                        Enable A/B Subject split testing
                      </span>
                      <p className="text-[10px] text-gray-400 font-medium">
                        Records two subject variants on this draft; no split delivery
                        runs and no winner is sent.
                      </p>
                    </div>
                    <button
                      role="switch" aria-checked={abTestingEnabled} aria-label="A/B testing"
                      type="button"
                      onClick={() => setAbTestingEnabled(!abTestingEnabled)}
                      className={`w-12 h-6 rounded-full p-0.5 transition-all cursor-pointer ${
                        abTestingEnabled ? "bg-primary" : "bg-gray-200 dark:bg-gray-800"
                      }`}
                    >
                      <div
                        className={`w-5 h-5 rounded-full bg-white transition-all transform ${
                          abTestingEnabled ? "translate-x-6" : ""
                        }`}
                      />
                    </button>
                  </div>

                  {abTestingEnabled && (
                    <div className="space-y-4 p-4 rounded-2xl bg-orange-50/10 dark:bg-orange-950/5 border border-orange-200/20 animate-fadeIn">
                      <div className="space-y-1">
                        <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                          Subject Variant A (Control)
                        </label>
                        <input
                          type="text"
                          value={abSubjectA}
                          onChange={(e) => setAbSubjectA(e.target.value)}
                          placeholder="e.g. Rainy Day Burger Combo BOGO"
                          className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-4 py-3 text-sm focus:outline-none dark:text-white"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-bold text-gray-500 uppercase tracking-wider block">
                          Subject Variant B (Test Hook)
                        </label>
                        <input
                          type="text"
                          value={abSubjectB}
                          onChange={(e) => setAbSubjectB(e.target.value)}
                          placeholder="e.g. Hot Burgers on a Rainy Day? Buy 1 Get 1 Free"
                          className="w-full rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-black px-4 py-3 text-sm focus:outline-none dark:text-white"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 5: REVIEW & SAVE */}
            {step === 5 && (
              <div className="space-y-6">
                <div className="rounded-2xl border border-primary/20 bg-primary/5 p-5 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-primary text-white">
                      <Check size={16} />
                    </span>
                    <h4 className="font-bold text-sm text-primary dark:text-emerald-400 uppercase tracking-wider">
                      Ready to Save as Local Draft
                    </h4>
                  </div>
                  <p className="text-xs text-gray-500">
                    Your campaign structure is validated. Saving records a draft in
                    this browser only — no provider is connected, so nothing is sent
                    or queued on any gateway.
                  </p>
                </div>

                <div className="divide-y divide-gray-100 dark:divide-gray-800 space-y-4 text-xs">
                  <div className="flex justify-between py-2 pt-0">
                    <span className="text-gray-400 font-bold uppercase tracking-wider">
                      Campaign Name:
                    </span>
                    <span className="font-extrabold text-gray-800 dark:text-gray-200">
                      {campaignName}
                    </span>
                  </div>

                  <div className="flex justify-between py-3">
                    <span className="text-gray-400 font-bold uppercase tracking-wider">
                      Objective:
                    </span>
                    <span className="font-extrabold text-accent dark:text-accent-light">{objective}</span>
                  </div>

                  <div className="flex justify-between py-3">
                    <span className="text-gray-400 font-bold uppercase tracking-wider">
                      Target Segment:
                    </span>
                    <span className="font-extrabold text-gray-800 dark:text-gray-200">
                      {audienceType}{" "}
                      {audienceType === "Custom Segment" &&
                        `(${segments.find((s) => s.id === selectedSegmentId)?.name})`}
                    </span>
                  </div>

                  <div className="flex justify-between py-3">
                    <span className="text-gray-400 font-bold uppercase tracking-wider">
                      Channels (recorded):
                    </span>
                    <span className="font-extrabold text-primary dark:text-emerald-400">
                      {channels.join(", ")}
                    </span>
                  </div>

                  {couponCode && (
                    <div className="flex justify-between py-3">
                      <span className="text-gray-400 font-bold uppercase tracking-wider">
                        Promo Coupon:
                      </span>
                      <span className="font-mono font-black text-xs text-accent dark:text-accent-light bg-orange-50 dark:bg-orange-950/20 px-2 py-0.5 rounded border border-orange-200/50">
                        {couponCode}
                      </span>
                    </div>
                  )}

                  <div className="flex justify-between py-3">
                    <span className="text-gray-400 font-bold uppercase tracking-wider">
                      Requested timing:
                    </span>
                    <span className="font-extrabold text-gray-800 dark:text-gray-200">
                      {scheduleType === "now"
                        ? "Save now (no send)"
                        : `Target ${scheduledDateTime} (stored only — not scheduled)`}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Navigation footer of card */}
            <div className="flex justify-between border-t border-gray-100 dark:border-gray-800 pt-5 mt-6">
              {step > 1 ? (
                <AdminButton variant="secondary" size="sm" onClick={handlePrev}>
                  <ArrowLeft size={14} />
                  <span>Previous</span>
                </AdminButton>
              ) : (
                <div />
              )}

              {step < 5 ? (
                <AdminButton
                  variant="primary"
                  size="sm"
                  onClick={handleNext}
                  disabled={!validateStep()}
                >
                  <span>Continue</span>
                </AdminButton>
              ) : (
                <AdminButton
                  variant="primary"
                  size="sm"
                  onClick={handleSaveDraft}
                  className="bg-gradient-to-r from-primary to-accent"
                >
                  <Megaphone size={14} />
                  <span>Save Local Draft</span>
                </AdminButton>
              )}
            </div>
          </AdminCard>
        </div>

        {/* STEP RIGHT COLS: PHONE PREVIEW MODULE */}
        <div className="space-y-6">
          <AdminCard
            title="Channel Preview"
            subtitle="Preview of how the alert renders on a customer phone"
          >
            {/* Phone shell container */}
            <div className="relative mx-auto max-w-[280px] h-[520px] rounded-[36px] border-[12px] border-gray-900 dark:border-gray-800 bg-gray-100 dark:bg-[#121212] overflow-hidden shadow-2xl flex flex-col">
              {/* Phone ear-speaker Notch */}
              <div className="absolute top-0 inset-x-0 h-4 bg-gray-900 dark:bg-gray-800 flex items-center justify-center z-30">
                <div className="w-16 h-2 rounded-full bg-black" />
              </div>

              {/* Screen Content */}
              <div
                className="flex-1 p-4 pt-8 flex flex-col justify-start relative z-10 bg-cover bg-center overflow-y-auto"
                style={{
                  backgroundImage: `url('https://images.unsplash.com/photo-1548345680-f5475ea5df84?w=300&auto=format&fit=crop&q=40')`,
                }}
              >
                <div className="absolute inset-0 bg-black/35 backdrop-blur-[1px] z-0" />

                <div className="relative z-10 space-y-4">
                  {/* Lock screen Clock */}
                  <div className="text-center text-white space-y-0.5 py-4">
                    <span className="block text-3xl font-light tracking-tight font-sans">
                      08:42
                    </span>
                    <span className="block text-[9px] font-bold uppercase tracking-widest text-gray-200">
                      Sunday, July 19
                    </span>
                  </div>

                  {/* Render preview card according to channels */}
                  {channels.map((chan) => {
                    const titleText = msgTitle || "Your promotion Title Here";
                    const bodyText =
                      msgBody ||
                      "Your detailed promotional marketing campaign message body will be previewed here in real-time as you compose it...";
                    const hasImage = msgImage && msgImage.trim().length > 0;

                    if (chan === "Push") {
                      return (
                        <div
                          key={chan}
                          className="rounded-2xl bg-white/90 dark:bg-[#1A1A1A]/95 p-3.5 shadow-lg border border-white/25 dark:border-gray-800/10 backdrop-blur-md animate-fadeIn text-gray-900 dark:text-white"
                        >
                          <div className="flex items-center gap-1.5 mb-1.5">
                            <div className="flex h-4 w-4 items-center justify-center rounded bg-primary text-white font-extrabold text-[8px]">
                              B
                            </div>
                            <span className="text-[9px] font-black uppercase tracking-widest text-gray-400">
                              BURGONOMICS
                            </span>
                            <span className="text-[8px] text-gray-400 font-mono ml-auto">now</span>
                          </div>
                          <h6 className="font-extrabold text-xs">{titleText}</h6>
                          <p className="text-[10px] text-gray-500 mt-0.5 leading-relaxed">
                            {bodyText}
                          </p>
                          {hasImage && (
                            <img
                              src={msgImage}
                              className="mt-2 rounded-xl h-24 w-full object-cover border border-gray-100"
                            />
                          )}
                        </div>
                      );
                    }

                    if (chan === "WhatsApp") {
                      return (
                        <div
                          key={chan}
                          className="rounded-2xl bg-[#DCF8C6]/95 p-3.5 shadow-lg border border-green-200/50 backdrop-blur-md animate-fadeIn text-gray-900"
                        >
                          <div className="flex items-center gap-1.5 mb-1 text-[8px] font-black uppercase tracking-widest text-green-700">
                            <Phone size={8} />
                            <span>BURGONOMICS SUPPORT</span>
                            <span className="ml-auto text-[7px] text-green-600">08:42 AM</span>
                          </div>
                          {hasImage && (
                            <img
                              src={msgImage}
                              className="mb-2 rounded-xl h-24 w-full object-cover"
                            />
                          )}
                          <p className="text-[10px] leading-relaxed font-sans">{bodyText}</p>
                          {couponCode && (
                            <div className="mt-2 bg-white/80 p-1.5 rounded-lg border border-dashed border-green-400 text-center text-[10px] font-bold font-mono text-primary">
                              Code: {couponCode}
                            </div>
                          )}
                        </div>
                      );
                    }

                    if (chan === "SMS") {
                      return (
                        <div
                          key={chan}
                          className="rounded-2xl bg-gray-200/90 dark:bg-gray-900/95 p-3.5 shadow-lg backdrop-blur-md animate-fadeIn text-gray-900 dark:text-white"
                        >
                          <div className="flex items-center gap-1.5 mb-1.5 text-[8px] font-black uppercase tracking-widest text-gray-400">
                            <MessageSquare size={8} />
                            <span>VZ-BURGMC</span>
                            <span className="ml-auto">now</span>
                          </div>
                          <p className="text-[10px] leading-relaxed font-mono">{bodyText}</p>
                        </div>
                      );
                    }

                    return null;
                  })}
                </div>
              </div>

              {/* Home Indicator swipe-bar */}
              <div className="absolute bottom-1 inset-x-0 h-1.5 flex items-center justify-center z-20">
                <div className="w-24 h-1 rounded-full bg-black dark:bg-gray-700" />
              </div>
            </div>
          </AdminCard>
        </div>
      </div>
    </div>
  );
};
