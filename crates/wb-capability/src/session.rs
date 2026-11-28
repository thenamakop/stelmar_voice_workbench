//! What the Start Session dialog shows, from the saved capability: which mode is selectable for the
//! ticked languages, where post-processing will run and how long until the transcript is ready.

use serde::{Deserialize, Serialize};

use crate::rules::ready_after_stop_min;
use crate::types::*;

/// The output script of spoken Hindi/Urdu, chosen by the organiser (GATES, 13 Nov 2026). Devanagari
/// is the default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HindiUrduScript {
    Devanagari,
    Nastaliq,
}

impl HindiUrduScript {
    /// The decoding language the script selects: Devanagari -> `hi`, Nastaliq -> `ur`.
    pub fn lang(self) -> Lang {
        match self {
            HindiUrduScript::Devanagari => Lang::Hi,
            HindiUrduScript::Nastaliq => Lang::Ur,
        }
    }
}

/// The session's languages: English (if ticked) and the Hindi/Urdu language in the chosen script.
pub fn session_langs(english: bool, hindi_urdu: bool, script: HindiUrduScript) -> Vec<Lang> {
    let mut v = Vec::new();
    if english {
        v.push(Lang::En);
    }
    if hindi_urdu {
        v.push(script.lang());
    }
    v
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveState {
    pub selectable: bool,
    /// Plain-words reason shown on the disabled option.
    pub reason: Option<String>,
    /// Selectable only because of the "Allow live captions anyway" switch.
    pub via_override: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionModel {
    pub lang: Lang,
    pub model: String,
    pub quality_unverified: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionPlan {
    /// Record + post-process: selected by default on every machine.
    pub default_mode: String,
    pub record_only: bool,
    pub record_only_reason: Option<String>,
    pub live: LiveState,
    pub devices: String,
    pub models: Vec<SessionModel>,
    pub ready_after_stop_min: Option<f64>,
    pub lags: bool,
    pub provisional: bool,
    pub partial: bool,
}

pub fn override_enabled(overrides: &[OverrideRecord], kind: OverrideKind) -> bool {
    overrides
        .iter()
        .rev()
        .find(|o| o.kind == kind)
        .is_some_and(|o| o.enabled && o.confirmed)
}

/// An override as it applies to this profile: processing while recording stays off, whatever an earlier
/// override says, when the profile's own recorder safety test did not pass (a later check can change that).
pub fn override_applies(cap: &Capability, kind: OverrideKind) -> bool {
    if kind == OverrideKind::ProcessWhileRecording && !cap.decision.process_while_recording {
        return false;
    }
    override_enabled(&cap.overrides, kind)
}

/// Is live text selectable for this language, counting the operator's overrides? The hard reasons
/// (slower than real time, lost speech) cannot be overridden.
pub fn live_state_for(cap: &Capability, lang: Lang) -> LiveState {
    let Some(ld) = cap.decision.languages.get(&lang) else {
        return LiveState {
            selectable: false,
            reason: Some(format!("{} has not been measured.", lang.name())),
            via_override: false,
        };
    };
    if ld.live.offered {
        return LiveState {
            selectable: true,
            reason: None,
            via_override: false,
        };
    }
    if !ld.live.hard_reasons.is_empty() {
        return LiveState {
            selectable: false,
            reason: ld.live.hard_reasons.first().cloned(),
            via_override: false,
        };
    }
    let can_override = override_enabled(&cap.overrides, OverrideKind::AllowLiveAnyway)
        && cap.decision.config.is_some()
        && ld.rolling.is_some();
    if can_override {
        return LiveState {
            selectable: true,
            reason: None,
            via_override: true,
        };
    }
    LiveState {
        selectable: false,
        reason: ld.live.soft_reasons.first().cloned(),
        via_override: false,
    }
}

/// The sessions the Hinglish model decodes when the system check chose it: English and Hindi together, and Hindi alone.
/// The queue has the same rule on language codes (`ProfileView::uses_hinglish`); a test in the app keeps them equal.
pub fn is_hinglish_session(langs: &[Lang]) -> bool {
    let has = |l: Lang| langs.contains(&l);
    (has(Lang::En) && has(Lang::Hi)) || (!langs.is_empty() && langs.iter().all(|l| *l == Lang::Hi))
}

/// The dialog's view of the profile for the ticked languages.
pub fn plan_session(cap: &Capability, langs: &[Lang]) -> SessionPlan {
    let d = &cap.decision;
    let mut models = Vec::new();
    let mut ready: Option<f64> = None;
    let mut lags = false;
    // Phase 6a (9a): where the check chose the Hinglish model, these sessions run on it, so the dialog names it and the
    // ready time is its speed, not the ranked pick's. shortcut: `rtf` is the Hindi cell the check judged (the pair
    // when a detector was accepted; only discrete cards have one). For a Hindi-only session that loads the model alone
    // it is close to, and probably a little over, the real speed (under a minute at about 0.25).
    let hinglish = d
        .hinglish
        .chosen_model()
        .filter(|_| d.config.is_some() && is_hinglish_session(langs));
    let on_hinglish = hinglish.zip(d.hinglish.rtf);
    if let Some((model, rtf)) = on_hinglish {
        for lang in langs {
            let detector = d.hinglish.chosen_detector().filter(|_| *lang == Lang::En);
            models.push(SessionModel {
                lang: *lang,
                model: detector.unwrap_or(model).to_owned(),
                quality_unverified: false,
            });
        }
        ready = Some(ready_after_stop_min(rtf));
    }
    for lang in langs.iter().filter(|_| on_hinglish.is_none()) {
        if let Some(rp) = d.languages.get(lang).and_then(|l| l.rolling.as_ref()) {
            models.push(SessionModel {
                lang: *lang,
                model: rp.model.clone(),
                quality_unverified: rp.quality_unverified,
            });
            ready = Some(ready.map_or(rp.ready_after_stop_min, |r: f64| {
                r.max(rp.ready_after_stop_min)
            }));
            lags |= rp.lags;
        }
    }
    // The ready time follows the slowest ticked language's model; recompute from the RTF so a
    // session of one language is not held back by another.
    if ready.is_none() && d.config.is_some() {
        ready = langs
            .iter()
            .filter_map(|l| d.languages.get(l).and_then(|x| x.rolling.as_ref()))
            .map(|rp| ready_after_stop_min(rp.rtf))
            .reduce(f64::max);
    }

    let live = if langs.is_empty() {
        LiveState {
            selectable: false,
            reason: Some("Tick at least one language.".into()),
            via_override: false,
        }
    } else if d.config.is_none() {
        LiveState {
            selectable: false,
            reason: d
                .record_only_reason
                .clone()
                .or_else(|| Some("This machine records only.".into())),
            via_override: false,
        }
    } else {
        let states: Vec<LiveState> = langs.iter().map(|l| live_state_for(cap, *l)).collect();
        match states.iter().find(|s| !s.selectable) {
            Some(blocked) => LiveState {
                selectable: false,
                reason: blocked.reason.clone(),
                via_override: false,
            },
            None => LiveState {
                selectable: true,
                reason: None,
                via_override: states.iter().any(|s| s.via_override),
            },
        }
    };

    SessionPlan {
        default_mode: "record_postprocess".to_string(),
        record_only: d.config.is_none(),
        record_only_reason: d.record_only_reason.clone(),
        live,
        devices: d
            .config
            .as_ref()
            .map_or_else(|| "none".to_string(), |c| c.label.clone()),
        models,
        ready_after_stop_min: ready,
        lags,
        provisional: d.provisional,
        partial: d.partial,
    }
}

/// Adds or replaces an override record (the log keeps every change).
pub fn set_override(
    cap: &mut Capability,
    kind: OverrideKind,
    enabled: bool,
    confirmed: bool,
    at: &str,
) {
    cap.overrides.push(OverrideRecord {
        kind,
        enabled,
        at: at.to_string(),
        confirmed,
    });
}
