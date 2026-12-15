use erandil_domain::Order;
use rust_decimal::Decimal;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum RmsError {
    #[error("insufficient buying power: required {required}, available {available}")]
    InsufficientMargin { required: Decimal, available: Decimal },
    #[error("invalid lot size: qty {qty} is not a multiple of lot_size {lot_size}")]
    InvalidLotSize { qty: Decimal, lot_size: Decimal },
}

/// Pre-trade Risk Management System (lot size, tick size, margin checks).
pub fn validate_lot_size(qty: Decimal, lot_size: Decimal) -> Result<(), RmsError> {
    if lot_size <= Decimal::ZERO || qty <= Decimal::ZERO || (qty % lot_size) != Decimal::ZERO {
        return Err(RmsError::InvalidLotSize { qty, lot_size });
    }
    Ok(())
}

pub fn check_buying_power(_order: &Order, required: Decimal, available: Decimal) -> Result<(), RmsError> {
    if available < required {
        return Err(RmsError::InsufficientMargin { required, available });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_decimal_macros::dec;

    #[test]
    fn lot_size_validation_works() {
        assert!(validate_lot_size(dec!(75), dec!(25)).is_ok());
        assert!(validate_lot_size(dec!(30), dec!(25)).is_err());
    }
}
