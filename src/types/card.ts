export interface CreditCard {
  id: string
  name: string
}

export interface CardPaymentInput {
  cardId: string
  month: string
  date: string
  amount_paise: number
}

export interface CardPayment extends CardPaymentInput {
  id: string
  updated_at: string
}
