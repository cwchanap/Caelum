use crate::model::{ActiveTrip, EconomyPreset, GameSnapshot, TripStatus};

pub(crate) const TRANSIT_TRIP_INCOME: i32 = 200;

pub(crate) fn completed_transit_trip_income(trip: &ActiveTrip) -> i32 {
    if !matches!(trip.status, TripStatus::Arrived | TripStatus::Late) {
        return 0;
    }

    if trip
        .route_plan
        .as_ref()
        .is_some_and(crate::trips::plan_used_transit)
    {
        TRANSIT_TRIP_INCOME
    } else {
        0
    }
}

pub(crate) fn apply_transit_income(state: &mut GameSnapshot, amount: i32) {
    if amount == 0 || state.rules.economy_preset == EconomyPreset::Creative {
        return;
    }

    let before = state.budget;
    state.budget = state.budget.saturating_add(amount);
    // Posted fare = isolated budget delta at this mutation site, so a
    // saturated credit still records what actually arrived.
    let posted = i64::from(state.budget) - i64::from(before);
    state.day_fares = state
        .day_fares
        .saturating_add(u32::try_from(posted).unwrap_or(0));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        Point, RouteLeg, RoutePlan, ServiceDirection, TransitMode, TripPosition, TripPurpose,
    };

    fn trip(status: TripStatus, modes: &[TransitMode]) -> ActiveTrip {
        trip_with_purpose(status, modes, TripPurpose::CommuteOutbound)
    }

    fn trip_with_purpose(
        status: TripStatus,
        modes: &[TransitMode],
        purpose: TripPurpose,
    ) -> ActiveTrip {
        let legs = modes
            .iter()
            .enumerate()
            .map(|(index, mode)| RouteLeg {
                mode: *mode,
                from: Point {
                    x: index as i32,
                    y: 0,
                },
                to: Point {
                    x: index as i32 + 1,
                    y: 0,
                },
                line_id: match mode {
                    TransitMode::Bus => Some("bus-1".to_string()),
                    TransitMode::Metro => Some("metro-1".to_string()),
                    TransitMode::Walk => None,
                },
                service_direction: match mode {
                    TransitMode::Walk => None,
                    TransitMode::Bus | TransitMode::Metro => Some(ServiceDirection::Loop),
                },
                board_itinerary_index: None,
                alight_itinerary_index: None,
            })
            .collect();

        ActiveTrip {
            used_transit: false,
            id: "trip-income-fixture".to_string(),
            sim_id: "sim-income-fixture".to_string(),
            purpose,
            origin: Point { x: 0, y: 0 },
            destination: Point {
                x: modes.len() as i32,
                y: 0,
            },
            position: TripPosition {
                x: modes.len() as f64,
                y: 0.0,
            },
            status,
            deadline: 1_000.0,
            route_plan: Some(RoutePlan {
                legs,
                estimated_seconds: 1.0,
            }),
            current_leg_index: modes.len(),
            patience_remaining: 240.0,
            current_leg_wait_seconds: 0.0,
            private_car_trip: None,
        }
    }

    #[test]
    fn optional_and_student_purposes_earn_the_same_transit_income() {
        // Stage-B characterization: the fare rule qualifies by terminal status
        // plus a transit route plan, never by trip purpose, so optional
        // outings and Student school commutes earn the existing $200.
        for purpose in [
            TripPurpose::OptionalOutbound,
            TripPurpose::OptionalReturn,
            TripPurpose::CommuteOutbound,
            TripPurpose::CommuteReturn,
        ] {
            assert_eq!(
                completed_transit_trip_income(&trip_with_purpose(
                    TripStatus::Arrived,
                    &[TransitMode::Bus],
                    purpose,
                )),
                200,
                "{purpose:?} bus travel earns the standard fare"
            );
            assert_eq!(
                completed_transit_trip_income(&trip_with_purpose(
                    TripStatus::Late,
                    &[TransitMode::Metro],
                    purpose,
                )),
                200,
                "{purpose:?} metro travel earns the standard fare"
            );
        }
    }

    #[test]
    fn completed_transit_journey_earns_fixed_income_once() {
        assert_eq!(
            completed_transit_trip_income(&trip(TripStatus::Arrived, &[TransitMode::Bus])),
            200,
        );
        assert_eq!(
            completed_transit_trip_income(&trip(TripStatus::Late, &[TransitMode::Metro])),
            200,
        );
        assert_eq!(
            completed_transit_trip_income(&trip(
                TripStatus::Arrived,
                &[TransitMode::Walk, TransitMode::Bus, TransitMode::Metro],
            )),
            200,
        );
    }

    #[test]
    fn non_revenue_trip_shapes_earn_zero() {
        assert_eq!(
            completed_transit_trip_income(&trip(TripStatus::Arrived, &[TransitMode::Walk])),
            0,
        );
        assert_eq!(
            completed_transit_trip_income(&trip(TripStatus::Arrived, &[])),
            0
        );
        assert_eq!(
            completed_transit_trip_income(&trip(TripStatus::Unserved, &[TransitMode::Bus])),
            0,
        );
        assert_eq!(
            completed_transit_trip_income(&trip(TripStatus::Riding, &[TransitMode::Bus])),
            0,
        );

        let mut planless = trip(TripStatus::Arrived, &[TransitMode::Bus]);
        planless.route_plan = None;
        assert_eq!(completed_transit_trip_income(&planless), 0);
    }

    #[test]
    fn standard_income_can_recover_negative_budget_and_saturates() {
        let mut state = crate::state::create_initial_snapshot();
        state.budget = -100;

        apply_transit_income(&mut state, 200);
        assert_eq!(state.budget, 100);
        assert_eq!(state.day_fares, 200);

        state.budget = i32::MAX - 50;
        apply_transit_income(&mut state, 200);
        assert_eq!(state.budget, i32::MAX);
        // The saturated credit posts only $50; the ledger must record the
        // posted amount, not the nominal fare.
        assert_eq!(state.day_fares, 250);
    }

    #[test]
    fn creative_and_zero_amount_do_not_mutate_budget() {
        let mut state = crate::state::create_initial_snapshot();
        state.budget = 123;
        state.rules.economy_preset = EconomyPreset::Creative;
        apply_transit_income(&mut state, 200);
        assert_eq!(state.budget, 123);

        state.rules.economy_preset = EconomyPreset::Standard;
        apply_transit_income(&mut state, 0);
        assert_eq!(state.budget, 123);
    }
}
