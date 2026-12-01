type IFormType = 'input' | 'password' | 'select' | 'datepicker' | 'text'

export interface IFormItem {
  field: string
  type: IFormType
  label: string
  rules?: any[]
  placeholder?: string
  options?: any[]
  otherOptions?: object
  isHidden?: boolean
}
