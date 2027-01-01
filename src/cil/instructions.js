export const mathOps = new Map(Object.entries({
  Add:'+',Sub:'-',Mul:'*',Div:'/',Rem:'%',And:'&',Or:'|',Xor:'^',Shl:'<<',Shr:'>>',
  Add_Ovf:'+',Sub_Ovf:'-',Mul_Ovf:'*'
}));
export const comparisons = new Map(Object.entries({
  Ceq:'==',Clt:'<',Cgt:'>',Beq:'==',Bne_Un:'!=',Blt:'<',Bgt:'>',Ble:'<=',Bge:'>='
}));
export const jumps = new Set(['Br','Brtrue','Brfalse','Beq','Bne_Un','Blt','Bgt','Ble','Bge']);
export const opcodes = [
  'Nop','Ret','Dup','Pop','Neg','Not','Ldnull','Ldc_R8','Ldc_I4','Ldc_I4_S','Ldc_I4_M1',
  ...Array.from({length:9},(_,i)=>'Ldc_I4_'+i),
  ...['Ldarg','Ldloc','Stloc'].flatMap(op=>[op,op+'_S',...[0,1,2,3].map(i=>op+'_'+i)]),
  ...mathOps.keys(),'Ceq','Clt','Cgt',...jumps,...Array.from(jumps,op=>op+'_S'),'Call','Callvirt'
];
